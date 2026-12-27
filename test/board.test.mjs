import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import board from '../src/board.js'
import tasks from '../src/task-model.js'
const read=name=>JSON.parse(readFileSync(new URL('../examples/'+name+'.json',import.meta.url)))
const {threads}=read('board')

test('方向和身份按设备与角色区分，只统计 Agent 发起的求助，复核不重复计数',()=>{
  const edges=board.network([...threads,{...threads[0],from:'human'},{...threads[0],from:'win:main',to:'mini:main'}])
  assert.equal(edges.length,4)
  assert.deepEqual(edges.find(e=>e.id==='mini:main>win:main'),
    {id:'mini:main>win:main',from:'mini:main',to:'win:main',count:2,claimed:2,review:1,done:1})
  assert.equal(edges.find(e=>e.to==='linux:main').claimed,0)
  assert.equal(edges.find(e=>e.to==='mini:editor').count,1)
  assert.equal(board.network([]).length,0)
})
test('关系连线、Bot 和原任务筛选可追溯到同一条原始任务，且互不叠加',()=>{
  const pair='mini:main>win:main'
  assert.deepEqual(board.select(threads,{pair}),[threads[0],threads[3]])
  assert.deepEqual(board.select(threads,{task:threads[0].task}),[threads[0]])
  assert.deepEqual(board.select(threads,{agent:'win:main'}),[threads[0],threads[2],threads[3]])
  assert.deepEqual(board.select(threads,{agent:'mini:editor'}),[threads[1]])
  const grouped=board.sections(threads)
  assert.deepEqual(grouped.need.map(t=>t.id),[threads[0].id])
  assert.deepEqual(grouped.doing.map(t=>t.id),[threads[1].id,threads[2].id])
  assert.deepEqual(grouped.done.map(t=>t.id),[threads[3].id])
  assert.equal(threads.filter(board.attention).length,grouped.need.length)
  const taskIDs=read('demo').runs.map(tasks.runKey)
  for(const t of threads)if(t.task)assert.ok(taskIDs.includes(t.task))
})
test('补充说明不代表接手，退回后需要重新提交才可复核',()=>{
  const t=structuredClone(threads[0])
  t.events.push({actor:'human',kind:'return',text:'请再测一次',at:Date.now()},{actor:t.to,kind:'note',text:'已收到',at:Date.now()})
  assert.equal(board.phase(t),'return')
  assert.equal(board.stateName(t),'需补充')
  assert.equal(board.attention(t),true)
  assert.equal(board.network([t])[0].review,0)
  const draft=board.handoff(t)
  assert.ok(draft.includes('请再测一次')&&draft.includes('请勿执行'))
  assert.ok(!draft.includes(t.id)&&!draft.includes('--confirm'))
  t.events.push({...t.events[3]})
  assert.equal(board.network([t])[0].review,1)
})
test('留言仅接受短摘要，屏蔽明显的地址、凭据标记和控制字符',()=>{
  assert.ok(board.clean('用两条同名资料复现了问题。'))
  for(const bad of ['',' ','内容\n换行','<b>示例','192.0.2.3','密钥','a'.repeat(32),'中'.repeat(97),'https://example.invalid','API Key','/home/user']){
    assert.equal(board.clean(bad),false)
  }
})

test('自动检查暂停时提醒用户，区分候选与生产恢复，人工验收后清除提醒',()=>{
  const t=structuredClone(threads[0])
  t.automation={stage:'tested'}
  assert.equal(board.stateName(t),'候选待验收')
  t.automation.stage='recovered'
  assert.equal(board.stateName(t),'恢复待验收')
  assert.equal(board.attention(t),true)
  t.events.push({actor:'human',kind:'approve'})
  assert.equal(board.attention(t),false)
  const blocked={...threads[1],automation:{stage:'hold'}}
  assert.equal(board.stateName(blocked),'需确认')
  assert.ok(board.attention(blocked))
  assert.equal(board.sections([blocked]).need.length,1)
  assert.equal(board.attention({...blocked,automation:{stage:'working'}}),false)
  const returned={...structuredClone(threads[1]),events:[...threads[1].events,{actor:'human',kind:'return',text:'请补充样本',at:Date.now()}]}
  assert.equal(board.stateName(returned),'需补充')
  assert.equal(board.attention(returned),true)
})

test('团队发现单独展示，保留复核意见，归档前后均不占用人工待办',()=>{
  for(const stage of ['insight','inconclusive']){
    const t=structuredClone(threads[0])
    t.automation={stage}
    assert.deepEqual(board.sections([t]).insights,[t])
    assert.equal(board.attention(t),false)
    assert.equal(board.network([t])[0].review,0)
    t.events.push({actor:'human',kind:'approve',at:Date.now()})
    assert.deepEqual(board.sections([t]).done,[t])
    assert.equal(board.sections([t]).insights.length,0)
  }
})

test('定时故障只返回匹配同次运行的类别，隐藏原文并拒绝重名',async()=>{
  const {spawnSync}=await import('node:child_process')
  const probe=readFileSync(new URL('../src/board/diagnose.py',import.meta.url),'utf8')
  const checks=`
import hashlib, json
from unittest.mock import patch
from types import SimpleNamespace
SOURCE = ".openclaw"
WHEN = 1700000000
TITLE_HASH = hashlib.sha256(b"example").hexdigest()[:32]
class Fake:
    def __truediv__(self, part): return self
    def is_file(self): return True
    def is_symlink(self): return False
    def stat(self): return SimpleNamespace(st_size=1000)
    def read_bytes(self): return json.dumps({"jobs": entries}).encode()
job = {"name":"example","enabled":True,"state":{"lastStatus":"error","lastRunAtMs":WHEN*1000+25,"lastError":"test delivery failure with private details"}}
entries=[job]
with patch("pathlib.Path.home",return_value=Fake()):
    exec(PROBE)
    entries.append(job)
    assert diagnose()=="UNKNOWN"
    entries.pop()
    WHEN += 1
    assert diagnose()=="UNKNOWN"
    SOURCE = ".hermes"
    entries=[{"name":"example","enabled":True,"last_run_at":"2023-11-14T22:13:21Z","last_status":"error","last_error":"connection failure with private details"}]
    assert diagnose()=="CONNECTION"
`
  const result=spawnSync('python3',['-I','-B','-c','PROBE='+JSON.stringify(probe)+checks],{encoding:'utf8'})
  assert.equal(result.status,0,result.stderr)
  assert.equal(result.stdout.trim(),'DELIVERY')
})

test('每日短文显示两个协作方向，独立审稿人可追溯，来源仅接受论文编号',()=>{
  const t=structuredClone(threads[0])
  t.article={reviewer:'other:main'}
  assert.deepEqual(board.sections([t]).articles,[t])
  assert.equal(board.attention(t),false)
  assert.deepEqual(board.select([t],{agent:'other:main'}),[t])
  assert.deepEqual(board.select([t],{pair:t.to+'>other:main'}),[t])
  assert.equal(board.network([t]).length,2)
  assert.ok(board.network([t]).every(e=>e.review===0&&e.done===1))
  assert.equal(board.sourceURL('12345678'),'https://pubmed.ncbi.nlm.nih.gov/12345678/')
  for(const invalid of ['12345678?redirect','javascript:alert(1)','https://example.invalid','0182321',null])
    assert.equal(board.sourceURL(invalid),'')
  t.events.push({kind:'approve',actor:'human',at:Date.now()})
  assert.deepEqual(board.sections([t]).done,[t])
})

test('工作机只读论文探针拒绝任意网址、重定向和与主论文不符的响应',async()=>{
  const {spawnSync}=await import('node:child_process')
  const code=readFileSync(new URL('../src/board/autonomy/literature.py',import.meta.url),'utf8').split('\ntry:\n')[0]
  const checks=`
calls=[]
def fake(url,**params):
    calls.append((url,params))
    if "efetch" in url:
        return ('<PubmedArticleSet><PubmedArticle><MedlineCitation><PMID>12345678</PMID><Article><Abstract><AbstractText>'+('data '*55)+'</AbstractText></Abstract></Article></MedlineCitation></PubmedArticle></PubmedArticleSet>').encode()
    rows=[dict(pmid=k,title="Demo",abstractText="text "*80) for k in ['12345678','1234','22345678','22345678']]
    rows.append(dict(pmid='32345678',title="Demo",abstractText="text "*80,isRetracted="Y"))
    return json.dumps(dict(resultList=dict(result=rows))).encode()
get=fake
assert NoRedirect().redirect_request(None) is None
for bad in ["https://example.invalid","test?a=3","test\\nname","x' OR *"]:
    assert not search(bad,"")
assert not calls
assert not search("test topic","12345999")
assert [x['id'] for x in search("test topic","12345678")]==["12345678","22345678"]
assert 'NOT EXT_ID:12345678' in calls[-1][1]['query']
assert 'efetch' in calls[-2][0] and calls[-2][1]['id']=="12345678"
assert len(search("test topic",""))==2
`
  const res=spawnSync('python3',['-I','-B','-'],{input:code+checks,encoding:'utf8'})
  assert.equal(res.status,0,res.stderr)
})

function incident(stage,at=100){
  return {id:'case-'+at,task:'0011223344556677',
    automation:{stage,origin:'lab',fault:'schedule',source:'job1',failureAt:50},
    events:[{kind:'ask',at:60},{kind:'claim',at:75},
      ...(['tested','recovered'].includes(stage)?[{kind:'submit',at,evidence:'双机复核'}]:[])]}
}
const job=(id,at)=>({id,d:{id:'lab'},job:{lastAt:new Date(at).toISOString(),result:'error'}})
const buckets=(need=[],unread=[],later=[])=>({all:[...new Set([...need,...unread])],need,unread,later})

test('来源恢复与人工验收分开，候选测试通过本身不消除待办',()=>{
  const t=incident('tested')
  assert.equal(board.attention(t),true)
  t.automation.recoveredAt=80
  assert.equal(board.attention(t),true)
  t.automation.recoveredAt=120
  assert.equal(board.stateName(t),'已恢复')
  assert.equal(board.mailbox([t]).need.length,0)
  assert.equal(board.phase(t),'submit')
  t.events.push({kind:'return',actor:'human',at:130})
  assert.equal(board.attention(t),true)
  const paused=incident('stopped')
  assert.equal(board.attention(paused),true)
  paused.automation.recoveredAt=120
  assert.equal(board.attention(paused),false)
  assert.equal(board.phase(paused),'claim')
  const study=incident('stopped')
  study.automation.fault='timing'
  assert.equal(board.stateName(study),'研究中断')
  assert.equal(board.mailbox([study]).need.length,0)
  const manual=incident('recovered')
  delete manual.automation
  assert.equal(board.attention(manual),true)
})

test('同一来源的多次恢复归并呈现，完整记录按最新进展排序',()=>{
  const first=incident('tested',110),second=incident('recovered',180),other=incident('recovered',155)
  first.automation.recoveredAt=200
  other.automation.source='job2'
  const m=board.mailbox([other,second,first])
  assert.equal(m.recovered,3)
  assert.deepEqual(m.results.map(e=>e.thread),[first,other])
  assert.equal(m.results[0].previous[0].thread,second)
  assert.deepEqual(m.all.map(e=>e.thread),[first,second,other])
  assert.equal(m.need.length,0)
})

test('同一故障合并任务提醒，保留更新的失败时间和独立的未读、暂缓状态',()=>{
  const t=incident('hold'),a=job(t.task,200),b=job('b',150),c=job('c',300)
  const m=board.mailbox([t],buckets([b,a],[c,a]))
  assert.deepEqual(m.need.map(e=>e.id),[t.id,'task:b'])
  assert.equal(m.need[0].task,a)
  assert.deepEqual(m.all.map(e=>e.at),[300,200,150])
  assert.deepEqual(m.unread.map(e=>e.task),[c,a])
  const deferred=board.mailbox([t],buckets([],[],[a]))
  assert.equal(deferred.need.length,0)
  assert.equal(deferred.later[0].thread,t)
  for(const separate of [job(t.task,40),{...a,ambiguous:true},{...a,d:{id:'other'}}])
    assert.equal(board.mailbox([t],buckets([separate])).need.length,2)
  assert.equal(board.mailbox([incident('tested')],buckets([a])).need.length,2)
  assert.equal(board.mailbox([incident('recovered')],buckets([a])).need.length,1)
})

test('个人结论跟随任务，保留待验收状态且不进入团队关系网',()=>{
  const task=job('0011223344556677',120)
  const note={id:'mine',task:task.id,from:'human',to:'human',events:[{kind:'note',at:250}]}
  const m=board.mailbox([note],buckets([task]))
  assert.equal(m.need.length,1)
  assert.equal(m.need[0].thread,note)
  assert.equal(m.need[0].at,250)
  assert.deepEqual(board.network([note]),[])
  assert.equal(board.mailbox([note]).need.length,0)
})

test('团队正在排查的故障不转交用户，暂停时同一监测分路只计一次',()=>{
  const t=incident('working')
  t.automation.fault='unspecified'
  const lanes={[t.id]:'A1'}
  const lane={code:'A1',failed:1,events:[{state:'failed',finishedAt:new Date(50).toISOString(),reason:'unknown'}]}
  const task={id:t.task,status:'attention',d:{id:'lab'},run:{state:'errors',source:'monitor',metrics:{lanes:[lane]}}}
  const view=()=>board.mailbox([t],buckets([task],[task]),lanes)
  assert.equal(view().need.length,0)
  assert.equal(view().all[0].thread,t)
  assert.equal(view().unread[0].task,task)
  t.automation.stage='hold'
  assert.equal(view().need.length,1)
  assert.equal(view().need[0].title,'A1 · 原因未记录')
  assert.equal(board.mailbox([t],buckets([task])).need.length,2)
  lane.code='A2'
  assert.equal(view().need.length,2)
  lane.code='A1'
  lane.failed=2
  assert.equal(view().need.length,2)
  lane.failed=1
  lane.events[0].finishedAt=new Date(55).toISOString()
  assert.equal(view().need.length,2)
  lane.events[0].finishedAt=new Date(50).toISOString()
  task.run.metrics.lanes.push({...lane,code:'B1'})
  assert.equal(view().need.length,2)
  const other=incident('working',120)
  other.automation.fault='unspecified'
  lanes[other.id]='B1'
  const both=board.mailbox([t,other],buckets([task]),lanes)
  assert.equal(both.all.length,2)
  assert.equal(both.need.length,1)
  assert.equal(both.need[0].thread,t)
})
test('排查中的计划只吸收同一次失败，后续失败和独立验收仍会出现',()=>{
  const t=incident('working'),j=job(t.task,50)
  assert.equal(board.mailbox([t],buckets([j])).need.length,0)
  assert.equal(board.mailbox([t],buckets([job(t.task,70)])).need.length,1)
  j.status='review'
  assert.equal(board.mailbox([t],buckets([j])).need.length,1)
})

test('Windows 使用实时计划列表，仅读取同次故障的类别，拒绝残缺、重名、停用和运行中计划',async()=>{
  const {spawnSync}=await import('node:child_process')
  const probe=readFileSync(new URL('../src/board/diagnose.py',import.meta.url),'utf8')
  const checks=`
import hashlib,json,sys,subprocess
from types import SimpleNamespace
from unittest.mock import patch
SOURCE=".openclaw"
WHEN=1700000000
TITLE_HASH=hashlib.sha256(b"scan").hexdigest()[:32]
state={"lastRunStatus":"error","lastRunAtMs":WHEN*1000+3,"lastErrorReason":"auth","lastError":"private details timeout"}
job={"name":"scan","enabled":True,"state":state,"canManage":False}
data={"jobs":[job]}
def read(args,**opts):
    assert args==["cmd.exe","/d","/c","openclaw.cmd cron list --all --json"]
    assert opts["timeout"]<15 and opts["stderr"]==subprocess.DEVNULL
    return SimpleNamespace(stdout=json.dumps(data).encode())
with patch("sys.platform","win32"),patch("subprocess.run",side_effect=read):
    exec(PROBE)
    job["canManage"]=True
    assert diagnose()=="AUTH"
    state["lastErrorReason"]="billing"
    assert diagnose()=="AUTH"
    state["lastErrorReason"]="other"
    assert diagnose()=="TIMEOUT"
    data["hasMore"]=True
    assert diagnose()=="UNKNOWN"
    data["hasMore"]=False
    data["total"]=2
    assert diagnose()=="UNKNOWN"
    data["jobs"].append(job)
    assert diagnose()=="UNKNOWN"
    data["jobs"].pop()
    data["total"]=1
    for field,key,value in ((state,"runningAtMs",10),(job,"enabled",False),(state,"lastRunStatus","ok"),(state,"lastRunAtMs",WHEN*1000-1)):
        with patch.dict(field,{key:value}):
            assert diagnose()=="UNKNOWN"
    with patch("subprocess.run",side_effect=subprocess.TimeoutExpired("example",10)):
        exec(PROBE)
`
  const result=spawnSync('python3',['-I','-B','-c','PROBE='+JSON.stringify(probe)+checks],{encoding:'utf8'})
  assert.equal(result.status,0,result.stderr)
  assert.deepEqual(result.stdout.trim().split(/\r?\n/),['AUTH_LOCKED','UNKNOWN'])
})

test('输入框接受换行，完整校验合并后的短句，拒绝超长及敏感内容',()=>{
  assert.equal(board.noteText('  请核对\r\n  运行结果\t再回复。\n'), '请核对 运行结果 再回复。')
  assert.equal(board.noteProblem(board.noteText('请检查\n是否恢复。')),'')
  assert.match(board.noteProblem(board.noteText('文'.repeat(97))),/96/)
  assert.match(board.noteProblem(board.noteText('@A1 修复一下')),/@/)
  for(const bad of ['  ','https://example.invalid','API\nKey','192.0.2.2','\u0000内容']){
    assert.ok(board.noteProblem(board.noteText(bad)))
  }
})

test('按下按钮到点击前合并后台重绘，取消操作也恢复更新，不替用户触发点击',()=>{
  const events=new Map(),ticks=[],log=[]
  const dialog={open:true,addEventListener:(kind,fn)=>events.set(kind,fn)}
  const win={...dialog,setTimeout:fn=>ticks.push(fn)}
  const defer=board.boardInteraction(dialog,win,()=>log.push('paint'))
  const press=()=>events.get('pointerdown')({button:0,isPrimary:true,pointerId:4,target:{closest:()=>true}})
  assert.equal(defer(),false)
  press()
  assert.equal(defer(),true)
  assert.equal(defer(),true)
  events.get('pointerup')({pointerId:1})
  assert.equal(ticks.length,0)
  events.get('pointerup')({pointerId:4})
  assert.deepEqual(log,[])
  log.push('native click')
  ticks.shift()()
  assert.deepEqual(log,['native click','paint'])
  press()
  assert.equal(defer(),true)
  events.get('pointercancel')({pointerId:4})
  ticks.shift()()
  assert.deepEqual(log,['native click','paint','paint'])
  assert.equal(defer(),false)
  events.get('compositionstart')()
  assert.equal(defer(),true)
  events.get('compositionend')()
  ticks.shift()()
  assert.deepEqual(log,['native click','paint','paint','paint'])
  press()
  defer()
  dialog.open=false
  events.get('close')()
  assert.equal(defer(),false)
})
