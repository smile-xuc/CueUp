import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import G from '../src/guide-model.js'
import Desk from '../src/model.js'

const now=Date.UTC(2026,0,1)
test('Balance 按用途和单卷余量预演，敏感资料不外移',()=>{
  const q=G.balanceQuestion
  assert.deepEqual(q('把 1.5 TB 的成品归档到 NAS'),{mode:'archive',gib:1536})
  assert.deepEqual(q('100 GiB 缓存放哪里'),{mode:'cache',gib:100})
  assert.equal(q('可以把签名和 Key 归档到 NAS 吗').mode,'private')
  assert.equal(q('资源分配，谁有数据盘做批处理').mode,'stage')
  assert.equal(q('谁可以做代码审查'),undefined)
  const disk=(purpose,room,readonly=false)=>({purpose,room:room*1024,volume:{readonly}})
  const plan={devices:[
    {device:'one',role:'coordinator',state:'current',at:now,tasks:[],
      disks:[disk('cache',50),disk('cache',100),disk('archive',500),disk('cache',600,true)]},
    {device:'two',role:'worker',state:'current',at:now,batchWindow:'later',tasks:[{kind:'review',rank:1}],disks:[disk('stage',150),disk('workspace',500)]},
    {device:'three',role:'observer',state:'offline',tasks:[],disks:[disk('cache',900)]}
  ]}
  const check=(mode,size,t=now)=>G.placement(plan,mode,size,t)
  assert.equal(check('cache',101).options.length,0)
  assert.equal(check('cache',100).options.length,1)
  assert.equal(check('private',5).options.length,0)
  assert.equal(check('cache',-1).valid,false)
  assert.equal(check('stage',150).options[0].device,'two')
  assert.equal(check('stage',150).options[0].purpose,'stage')
  assert.equal(check('stage',200).options[0].purpose,'workspace')
  assert.equal(check('stage',200).options[0].window,'later')
  plan.devices[1].batchWindow=null
  assert.equal(check('stage',200).options.length,0)
  assert.equal(check('archive',null).top('review'),'two')
  assert.equal(check('archive',100,now+60001).top('review'),undefined)
  assert.equal(check('cache',null,now-1).options.length,0)
  assert.equal(check('archive',500,now+60000).options.length,1)
})
test('a preference cannot activate a blocked, future or stale candidate',()=>{
  const rows={agent:[
    {device:'one',decision:'suggest',at:now-60000},
    {device:'two',decision:'blocked',at:now},
    {device:'three',decision:'suggest',at:now+5}
  ]}
  assert.equal(G.available(rows,'agent','two',now).pick.device,'one')
  assert.equal(G.available(rows,'agent','one',now+1).pick,undefined)
  assert.equal(G.available(null,'agent','one',now).pick,undefined)
  assert.equal(G.classify('仅本地完成代码审查'),'models')
  assert.equal(G.classify('外部 PR CI'),'ci')
  assert.equal(G.classify('签名发布 macOS'),'write')
})
test('comparable manual choices are scoped and expire',()=>{
  const list=['alpha','beta']
  let items=[]
  const learn=(d,options=list)=>items=G.record(items,'demo','agent',options,d,now)
  const tendency=(p='demo',t=now)=>G.tendency(items,p,'agent',list,t)
  for(let i=0;i<6;i++)learn('alpha',['alpha'])
  assert.equal(items.length,0)
  for(let i=0;i<4;i++)learn('alpha')
  assert.equal(tendency(),null)
  learn('beta',[...list].reverse())
  assert.deepEqual(tendency(),{device:'alpha',count:4,total:5})
  assert.equal(tendency('other'),null)
  assert.equal(tendency('demo',now+31*86400000),null)
  assert.equal(G.tendency(items,'demo','mac',list,now),null)
  assert.equal(G.tendency(items,'demo','agent',[...list,'third'],now),null)
  learn('beta')
  assert.equal(tendency(),null)
})
test('idle comparison rejects duplicates, unknown power, busy screens and isolated spikes',()=>{
  const s={cpu:14,idle:true,ac:true,at:now}
  for(const extra of [{ac:null},{cpu:null},{idle:false},{at:now-70000}])assert.equal(G.idleSample([],{...s,...extra},now).length,0)
  let list=[]
  for(const [i,cpu] of [3,3,14,3,2,14,15,15].entries()){
    const at=now+(i-7)*60000
    list=G.idleSample(list,{...s,at,cpu},at)
  }
  assert.equal(G.idleSample(list,s,now).length,8)
  assert.deepEqual(G.baseline(list,s,now),{count:8,median:3,recheck:true})
  assert.equal(G.baseline(list,{ac:false},now).count,0)
  list.at(-2).cpu=2
  assert.equal(G.baseline(list,s,now).recheck,false)
})
test('schedule collisions exclude past, disabled and stale jobs',()=>{
  const time=t=>new Date(now+t).toISOString()
  const job=(title,t)=>({title,nextAt:time(t),mode:'enabled'})
  const group={source:'sample',asOf:time(0),jobs:[job('A',60),job('B',120),job('C',-1),{...job('A',60),mode:'disabled'}]}
  const devices=[{id:'one',schedules:[group,{...group,stale:true}]},{id:'two',schedules:[{...group,jobs:[job('A',60)]}]}]
  const {same,peaks}=G.overlaps({devices},now)
  assert.deepEqual(same.map(g=>g.length),[2])
  assert.deepEqual(peaks.map(g=>g.length),[2])
})
test('only literal workflow hints are returned, no script execution or input echo',()=>{
  const files=[{name:'package.json',text:JSON.stringify({scripts:{test:'throw Error("untrusted")'}})},
    {name:'Cargo.lock',text:'untrusted'},
    {name:'clock.yaml',text:'on: [pull_request]\nruns-on: [self-hosted, ubuntu-latest]\n  node: [20,22,24]\n- run: cargo test\n- run: untrusted'}]
  const v=G.inspect(files)
  assert.deepEqual(v.nodes,['20','22','24'])
  assert.deepEqual(v.locks,['Cargo.lock'])
  assert.deepEqual(G.missingTools(v,{tools:['git','node','rustc']}),['cargo'])
  assert.deepEqual(v.targets,['Linux'])
  assert.equal(v.matrixRust&&v.external&&v.privateRunner,true)
  assert.doesNotMatch(JSON.stringify(v),/untrusted/)
  assert.match(G.tips(v).join(' '),/外来/)
  assert.equal(G.inspect([{name:'ci.yml',text:'runs-on: $'+'{{ matrix.os }}'}]).unknown,true)
  for(const f of [{name:'.env',text:'x'},{name:'ci.yml',text:'x'.repeat(262145)}])assert.throws(()=>G.inspect([f]))
})
test('prices require two estimates, explicit comparison and a qualified model',()=>{
  const m={state:'ready',score:{localCost:3,cloudCost:2}}
  assert.equal(G.compareCost(m,false),'local')
  assert.equal(G.compareCost(m,true),'checkCloud')
  assert.equal(G.compareCost({...m,state:'busy'},true),'unknown')
  m.score.cloudCost=null
  assert.equal(G.compareCost(m,true),'unknown')
})
test('protected handoff carries one stable action in both preview commands',()=>{
  const db=JSON.parse(readFileSync(new URL('../examples/demo.json',import.meta.url)))
  const r=Desk.teamRows(Desk.validate(db),Date.parse(db.capturedAt))[1]
  const order={task:'sample',targets:[{d:r.d,b:Desk.botsFor(r,0)[0]}],resource:'write-sample',actionId:'b'.repeat(32)}
  const text=Desk.handoff(order)
  assert.equal(text.split('--resource write-sample --action '+order.actionId).length,3)
  assert.ok(text.includes('--resource write-sample --action '+order.actionId+' --detach\n'))
  assert.doesNotMatch(text,/--confirm/)
  for(const bad of [{resource:'desktop --confirm'},{actionId:'a'},{targets:[...order.targets,...order.targets]}])assert.throws(()=>Desk.handoff({...order,...bad}))
})
test('worker rechecks loaded model digest and fails closed without real network',()=>{
  const script=readFileSync(new URL('../src/probes/models.py',import.meta.url))
  const code=String.raw`
import http.client, sys, json
tag=dict(name="sample",digest="a"*64,context_length=4096,size=2048)
class Fake:
    def __init__(self,host,port,timeout):
        assert (host,port)==("127.0.0.1",11434)
    def request(self,method,path,body,headers):
        self.path=path
        assert method==("POST" if path=="/api/generate" else "GET")
        print(path,file=sys.stderr)
        if body:
            payload=json.loads(body)
            assert payload["stream"] is False and payload["prompt"]=="sample text"
    status=200
    def getresponse(self): return self
    def close(self): pass
    def read(self,n):
        if self.path=="/api/generate":
            return json.dumps(dict(done=True,response="ok",model="sample",eval_count=1)).encode()
        if sys.argv[-1]=="offline":raise ConnectionError()
        models=[tag,dict(tag,name="cloud-a"),dict(tag,name="alias",remote_host="invalid")]
        return json.dumps(dict(models=models)).encode()
http.client.HTTPConnection=Fake
exec(sys.stdin.buffer.read(${script.length}))
`
  function run(args=[],digest='a'){
    const call=JSON.stringify({name:'sample',digest:digest.repeat(64),context:4096,prompt:'sample text'})
    return spawnSync('python3',['-I','-B','-c',code,...args],{input:Buffer.concat([script,Buffer.from(call)]),encoding:'utf8',timeout:5000})
  }
  const result=run()
  assert.deepEqual(JSON.parse(result.stdout).map(x=>x.name),['sample'])
  const ok=run(['infer'])
  assert.equal(ok.status,0,ok.stderr)
  assert.equal(JSON.parse(ok.stdout).reply,'ok')
  assert.match(ok.stderr,/\/api\/generate/)
  for(const fail of [run(['infer'],'c'),run(['offline'])]){
    assert.notEqual(fail.status,0)
    assert.doesNotMatch(fail.stderr,/\/api\/generate/)
  }
})

test('folder picker limits reads to named manifests and workflow YAML',async()=>{
  const seen=[],missing=()=>{throw Object.assign(new Error(),{name:'NotFoundError'})}
  const entry=name=>({kind:'file',getFile:async()=>({name})})
  const root={
    getFileHandle(name){seen.push(name);return name==='package.json'?entry(name):missing()},
    getDirectoryHandle(name){
      assert.equal(name,'.github')
      return {getDirectoryHandle(next){
        assert.equal(next,'workflows')
        return {entries:async function*(){
          yield ['ci.yaml',entry('ci.yaml')]
          yield ['nested.yaml',{kind:'directory'}]
          yield ['note.txt',{kind:'file',getFile(){throw Error()}}]
        }}
      }}
    }
  }
  assert.deepEqual((await G.scanFolder(root)).map(x=>x.name),['package.json','ci.yaml'])
  assert.deepEqual(seen,G.manifests)
})

test('optimized builds differ from publishing and signing',()=>{
  const ci=run=>G.inspect([{name:'ci.yml',text:'runs-on: ubuntu-latest\n- run: '+run}])
  assert.equal(ci('cargo build --release --locked').sign,false)
  assert.equal(ci('gh release create sample').sign,true)
  assert.equal(ci('codesign sample').sign,true)
})

test('区分五种任务，单写者、CI 和本地推理限制优先',()=>{
  for(const [query,kind] of [['浏览器验收','browser'],['编译 Rust','build'],['只读诊断','diagnose'],['整理资料','research'],['代码审查','review'],['发布 Rust 构建','write'],['仅局域网代码审查','models'],['CI 浏览器验收','ci']])
    assert.equal(G.classify('哪台适合'+query),kind)
})
test('失败尝试仅允许封闭字段、顺序一致的原因和范围内的用时',()=>{
  const a={step:'inference',elapsedMs:900,httpStatus:504,reason:'timeout'}
  const e={state:'failed',startedAt:new Date(now).toISOString(),finishedAt:new Date(now+1000).toISOString(),attempts:1,reason:'timeout',attemptDetails:[a]}
  assert.ok(Desk.validAttempts(e))
  assert.equal(Desk.validAttempts({...e,attempts:2}),false)
  for(const bad of [{step:'command'},{reason:'network'},{elapsedMs:1001},{httpStatus:200}])
    assert.equal(Desk.validAttempts({...e,attemptDetails:[{...a,...bad}]}),false)
  assert.throws(()=>Desk.validAttempts({...e,attemptDetails:[{...a,raw:'text'}]}))
})

test('操作系统约束和待核对的工具链分开判断',()=>{
  assert.equal(G.classify('哪台 Linux 可以做浏览器验收'),'browser')
  assert.deepEqual(G.platforms('哪台 Linux 可以做浏览器验收'),['Linux'])
  assert.equal(G.classify('Windows 上编译 Rust'),'build')
  assert.deepEqual(G.platforms('macOS 和 Windows 验收'),['Windows','macOS'])
  assert.equal(G.classify('构建项目'),'agent')
})
