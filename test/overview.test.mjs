import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { once } from 'node:events'
import Desk from '../src/model.js'
import { dispatch, check } from './reference/cueup.mjs'
import { receipts } from './reference/receipts.mjs'
import { createDesk } from './reference/serve.mjs'

const sample=()=>Desk.validate(JSON.parse(readFileSync(new URL('../examples/demo.json',import.meta.url))))
const target={id:'mini',profile:'hermes',name:'Example',alias:'example-lab',dispatch:true}

test('待关注按记录计数，核对只影响选中的回复，可撤销且不改变回执',()=>{
  const db=sample(),original=structuredClone(db)
  const reply=db.runs.find(r=>r.state==='review')
  const all=Desk.workQueue(db.runs)
  assert.equal(all.attention.length,Desk.summary(db).pending)
  assert.deepEqual([all.replies,all.other,all.monitors,all.outdated],[1,2,1,0])
  const checked=new Set(db.runs.map(r=>r.id))
  const marked=Desk.workQueue(db.runs,checked)
  assert.deepEqual(marked.reviewed,[reply])
  assert.deepEqual(marked.attention,all.attention.filter(r=>r!==reply))
  assert.equal(Desk.workQueue(Desk.filter(db,'',reply.project),checked).attention.length,0)
  checked.delete(reply.id)
  assert.deepEqual(Desk.workQueue(db.runs,checked),all)
  assert.deepEqual(db,original)
})

test('延迟且有失败的同一监测只算一次，过期和缺失另列，刷新后重新判断',()=>{
  const db=sample(), now=Date.parse(db.capturedAt)
  const queue=t=>Desk.workQueue(Desk.projectRows(db,t))
  const fresh=queue(now+300000)
  assert.equal(fresh.monitors,1)
  const [why,action]=Desk.workAdvice(fresh.attention.find(r=>r.source==='monitor'))
  assert.match(why,/1 \/ 2 路输入/)
  assert.match(why,/1 \/ 12 次调用失败/)
  assert.match(action,/失败时段/)
  const old=queue(now+300001)
  assert.deepEqual([old.monitors,old.outdated,old.attention.length],[0,2,5])
  assert.match(Desk.workAdvice(old.attention.at(-1))[0],/5 分钟/)
  assert.deepEqual(queue(now),fresh)
  const last=db.runs.at(-1)
  last.metrics=null
  last.state='unknown'
  const missing=queue(now)
  assert.deepEqual([missing.monitors,missing.outdated,missing.other],[0,1,2])
  assert.match(Desk.workAdvice(last)[0],/监测数据/)
})

test('不同入口给出可核查的下一步，执行中和已验收的工作不提醒',()=>{
  const {runs}=sample()
  assert.match(Desk.workAdvice(runs[0])[1],/避免重复派单/)
  assert.match(Desk.workAdvice(runs[2])[1],/Telegram/)
  assert.match(Desk.workAdvice(runs[4])[1],/原 Telegram 对话/)
  for(const i of [1,3,5])assert.equal(Desk.workAdvice(runs[i]),null)
})

test('总览和简报按项目聚合，过期读数保留缺失数，隐藏旧的运行状态',()=>{
  const db=sample(), now=Date.parse(db.capturedAt)
  const fresh=Desk.overview(db,now)
  assert.equal(fresh.sessions,22)
  assert.equal(fresh.reached,4)
  assert.equal(fresh.missing,1)
  assert.equal(fresh.pending,3)
  assert.deepEqual(fresh.projects,[{project:'资料同步',fresh:4,total:5,calls:36,failed:1,missing:0,latest:'2026-12-12T01:28:00Z'}])
  assert.doesNotMatch(JSON.stringify(fresh),/evidence|title|buckets|alias|采集/)
  db.runs.at(-1).state='stale'
  const partial=Desk.overview(db,now)
  assert.equal(partial.projects[0].total,3)
  assert.equal(partial.projects[0].calls,24)
  assert.equal(partial.projects[0].missing,1)
  const old=Desk.overview(db,now+300001)
  assert.equal(old.expired,true)
  assert.equal(old.reached,null)
  assert.equal(old.sessions,null)
  assert.equal(old.projects[0].missing,2)
  assert.equal(old.projects[0].total,0)
  assert.ok(old.devices.every(d=>d.link==='unknown' && !d.lastAt))
})

test('时段与全天的调用、失败数必须一致，兼容旧读数',()=>{
  const db=sample()
  const m=db.runs.at(-1).metrics
  for(const change of [
    v=>v.buckets.pop(), v=>v.buckets[0].calls++, v=>v.buckets[0].failed=2,
    v=>v.buckets[1].failed++, v=>v.buckets[0].raw='private', v=>v.buckets[2].calls=-1
  ]){
    const value=structuredClone(m)
    change(value)
    assert.throws(()=>Desk.monitorState(value))
  }
  delete m.buckets
  assert.doesNotThrow(()=>Desk.validate(db))
})

test('派单项目只由管理机指定，项目和任务不进命令，回复无法重新归属',async()=>{
  const project='产品验收'
  const log=[]
  const args=['--project',project]
  const plan=await dispatch([target],['plan',target.id,...args])
  assert.equal(plan.project,project)
  const result=await dispatch([target],['send',target.id,...args,'--confirm'],['private task'],async (command,body)=>{
    assert.doesNotMatch(command.join(' '),/产品验收|private task/)
    assert.equal(body,'private task')
    return 'private reply'
  },(id,device,phase,project)=>log.push({id,device,phase,project,at:1000+log.length*2000}))
  const json=log.map(v=>JSON.stringify(v)).join('\n')
  assert.doesNotMatch(json,/private/)
  const db=sample()
  const current=receipts(db,json,5000)
  const receipt=current.runs.at(-1)
  assert.equal(receipt.id,'cli-'+result.receipt)
  assert.equal(receipt.state,'review')
  assert.equal(receipt.project,project)
  assert.match(receipt.evidence,/2 秒/)
  const bad=json+'\n'+JSON.stringify({...log[0],project:'另一组',at:4000})
  assert.deepEqual(receipts(db,bad,5000),current)
  for(const name of ['',' a','a/b','a;echo','x'.repeat(25),'<input>','sk-example']){
    await assert.rejects(dispatch([target],['plan',target.id,'--project',name]))
  }
})

test('check 单独核验目标机命令参数，缺少参数不能通过，不会启动对话',async()=>{
  const inspector=async (args,stdin,timeout)=>{
    assert.equal(args.at(-2),target.alias)
    assert.match(args.at(-1),/chat --help$/)
    assert.equal(stdin,'')
    assert.equal(timeout,22000)
    return ' --query-file PARAM --oneshot --quiet\nprivate'
  }
  const result=await check([target],target.id,inspector)
  assert.equal(result.supported,true)
  assert.doesNotMatch(JSON.stringify(result),/private|alias/)
  const win={...target,profile:'openclaw'}
  assert.equal((await check([win],target.id,async()=>'--message-file - --json')).supported,false)
  await assert.rejects(check([target],'elsewhere',inspector))
})

test('回执轮询无需 SSH，能看到派单状态变化，读取异常不影响上次快照',async t=>{
  let checks=0,log='',bad=false
  const service=await createDesk(async()=>{checks++;return sample()},db=>bad?{...db,private:'hidden'}:receipts(db,log,5000))
  service.listen(0,'127.0.0.1')
  await once(service,'listening')
  t.after(()=>{service.closeAllConnections();service.close()})
  const get=()=>fetch('http://127.0.0.1:'+service.address().port+'/api/status',{headers:{'X-CueUp':'status'}})
  const item={id:'b'.repeat(32),device:target.id,at:1000}
  log=JSON.stringify({...item,phase:'start',project:'验收'})
  assert.equal((await (await get()).json()).runs.at(-1).state,'waiting')
  log+='\n'+JSON.stringify({...item,phase:'reply',at:2000})
  assert.equal((await (await get()).json()).runs.at(-1).state,'review')
  bad=true
  assert.equal((await get()).status,503)
  bad=false
  assert.equal((await (await get()).json()).runs.at(-1).project,'验收')
  assert.equal(checks,1)
})
