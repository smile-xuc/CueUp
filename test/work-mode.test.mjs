import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import Desk from '../src/model.js'
import M from '../src/task-model.js'

const sample=()=>Desk.display(JSON.parse(readFileSync(new URL('../examples/demo.json',import.meta.url))))
const rows=db=>M.collect(db,Date.parse(db.capturedAt))
test('work mode lists each source once and never creates tasks from session activity',()=>{
  const db=sample(),items=rows(db)
  assert.equal(items.length,db.runs.length+Desk.scheduleRows(db).length)
  const state=M.restore(null,items)
  const sections=M.organize(items,state)
  assert.equal(sections[0].id,'status:"attention"')
  assert.equal(sections[0].rows[0].job.result,'error')
  assert.deepEqual(items.filter(t=>t.status==='running').map(t=>t.run.state),['running'])
  assert.equal(items.find(t=>t.run?.state==='waiting').status,'waiting')
  assert.equal(items.find(t=>t.run?.state==='review').status,'review')
  assert.equal(items.find(t=>t.run?.state==='current').status,'monitor')
  assert.equal(items.find(t=>t.job?.mode==='paused').status,'quiet')
})
test('signal changes call for attention without converting old data to running, success or an alert storm',()=>{
  const db=sample(),now=Date.parse(db.capturedAt)
  const before=M.collect(db,now),after=M.collect(db,now+300001)
  assert.equal(after.some(t=>t.status==='running'||t.status==='attention'),false)
  assert.ok(after.filter(t=>t.job).every(t=>t.status==='stale'))
  assert.equal(after.some((t,i)=>M.notice(before[i],t)),false)
  const prior=before.find(t=>t.status==='running')
  for(const status of ['review','attention','waiting','quiet'])assert.equal(M.notice(prior,{...prior,status}),true)
  const stale=after.find(t=>t.id===prior.id)
  assert.equal(M.notice(stale,prior),false)
  const runningDevice=prior.d.id
  assert.equal(M.collect(db,now,new Set(),d=>d===runningDevice).find(t=>t.id===prior.id).status,'stale')
})
test('marking a reply checked is reversible and does not mean acceptance',()=>{
  const db=sample(),reply=rows(db).find(t=>t.status==='review')
  const checked=M.collect(db,Date.parse(db.capturedAt),new Set([reply.run.id])).find(t=>t.id===reply.id)
  assert.equal(checked.label,'已核对')
  assert.equal(checked.run.state,'review')
  assert.equal(rows(db).find(t=>t.id===reply.id).status,'review')
})
test('schedule identity survives updated results, keeps hosts separate and treats duplicate names as ambiguous',()=>{
  const db=sample(),job=rows(db).find(t=>t.job?.result==='error')
  assert.equal(M.jobKey({...job.job,result:'ok',nextAt:null}),job.id)
  assert.notEqual(M.jobKey({...job.job,device:'different'}),job.id)
  assert.notEqual(M.jobKey({...job.job,source:'codex'}),job.id)
  const group=job.d.schedules.find(g=>g.source===job.job.source)
  group.jobs.push({...group.jobs.find(j=>j.title===job.title)})
  const items=rows(db)
  assert.equal(items.some(t=>t.id===job.id),false)
  assert.equal(items.filter(t=>t.ambiguous).length,1)
  assert.equal(M.restore({active:job.id,tabs:[job.id]},items).active,'')
})
test('switching, splitting and closing uses recent order without moving or stopping the anchored task',()=>{
  const items=rows(sample()),s=M.restore(null,items)
  const [a,b,c]=items.map(t=>t.id)
  for(const id of [a,b,c,b])M.activate(s,id)
  assert.deepEqual(s.tabs,[a,b,c])
  assert.equal(M.previous(s),c)
  M.split(s,c)
  assert.equal(s.anchor,b)
  M.activate(s,a)
  assert.deepEqual([s.anchor,s.active,M.previous(s)],[b,a,c])
  M.activate(s,b)
  assert.deepEqual([s.anchor,s.active],[a,b])
  M.close(s,b)
  assert.deepEqual([s.anchor,s.active],[a,c])
  M.close(s,c)
  assert.deepEqual([s.anchor,s.active],['',a])
  M.close(s,a)
  assert.equal(s.active,'')
})
test('a task exists once per grouping, pins retain their team, explicit project and host identity',()=>{
  const items=rows(sample()),s=M.restore(null,items)
  const [a,b]=items
  assert.notEqual(a.d.id,b.d.id)
  s.pins=[a.id]
  s.names[a.id]=s.names[b.id]='交接'
  for(const mode of ['status','project','device','group']){
    s.mode=mode
    const result=M.organize(items,s)
    assert.equal(new Set(result.flatMap(g=>g.rows.map(t=>t.id))).size,items.length)
    assert.equal(result.flatMap(g=>g.rows).length,items.length)
    if(mode==='status')assert.equal(result[0].id,'pins')
    if(mode==='group')assert.deepEqual(result.find(g=>g.title==='交接').rows,[a,b])
  }
  assert.deepEqual(M.organize(items,s,'交接 '+b.d.name).flatMap(g=>g.rows),[b])
})
test('workspace restoration validates local metadata and cannot inject tasks or save drafts',()=>{
  const items=rows(sample()),[a,b]=items
  const s=M.restore({tabs:[a.id,a.id,'missing'],active:b.id,mode:'invalid',anchor:a.id,recent:[b.id],
    pins:[a.id,a.id],draft:'not stored',names:{[a.id]:'https://example.invalid',[b.id]:'复核'}},items)
  assert.deepEqual(s,{tabs:[a.id],active:a.id,anchor:'',recent:[],pins:[a.id],mode:'status',names:{[b.id]:'复核'}})
  assert.equal(JSON.stringify(s).includes(a.title),false)
})

test('task history traverses visits in both directions without changing quick switch semantics',()=>{
  const items=rows(sample()),s=M.restore(null,items),nav=M.navigation()
  const [a,b,c,d]=items.map(t=>t.id)
  function open(id){
    M.activate(s,id)
    nav.visit(id)
  }
  function step(dir){
    const hop=nav.target(s,dir)
    if(!hop)return
    nav.seek(hop.index);open(hop.id)
    return s.active
  }
  for(const id of [a,b,c,c])open(id)
  assert.equal(step(-1),b)
  assert.equal(M.previous(s),c)
  assert.equal(step(-1),a)
  assert.equal(step(-1),undefined)
  assert.equal(step(1),b)
  assert.equal(step(1),c)
  assert.equal(step(-1),b)
  open(d)
  assert.equal(step(1),undefined)
  assert.deepEqual(s.tabs,[a,b,c,d])
  assert.equal(step(-1),b)
  assert.equal(step(-1),a)
})
test('history skips closed, missing and anchored tabs and resets on workspace replacement',()=>{
  const items=rows(sample()),s=M.restore(null,items),nav=M.navigation()
  const [a,b,c,d,e]=items.map(t=>t.id)
  for(const id of [a,b,c,d,e]){M.activate(s,id);nav.visit(id)}
  nav.forget(b);M.close(s,b)
  s.tabs=s.tabs.filter(id=>id!==c)
  s.anchor=d
  const back=nav.target(s,-1)
  assert.equal(back.id,a)
  nav.seek(back.index);M.activate(s,back.id)
  assert.equal(s.anchor,d)
  assert.equal(nav.target(s,1).id,e)
  nav.clear()
  assert.equal(nav.target(s,1),null)
  assert.equal(nav.target(s,-1),null)
})
test('history has a bounded window and distinguishes repeated visits to a task',()=>{
  const items=rows(sample()),s=M.restore(null,items),nav=M.navigation()
  for(let i=0;i<105;i++){
    const id=items[i%3].id
    M.activate(s,id);nav.visit(id)
  }
  assert.equal(nav.index(),99)
  assert.equal(nav.find(5),-1)
  assert.equal(nav.find(6),0)
  assert.equal(nav.find(nav.token()),99)
  assert.equal(nav.visit(s.active),'')
})
