import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import Desk from '../src/model.js'

const sample=()=>JSON.parse(readFileSync(new URL('../examples/demo.json',import.meta.url)))
function fixture(){
  const db=sample()
  const run=db.runs.at(-1), m=run.metrics, [a,b]=m.lanes
  m.fresh=2
  a.lastInputAt='2026-12-12T01:22:00Z'
  run.state='errors'
  return {db,run,m,a,b,now:Date.parse(db.capturedAt)}
}

test('同一路失败结束后有成功才算恢复，保留历史失败且移出待关注',()=>{
  const {db,run,m,a,b,now}=fixture()
  assert.equal(Desk.monitorState(m),'errors')
  assert.equal(Desk.incident(a).recovered,false)
  const failure=a.events[0]
  failure.reason='inference_or_json'
  a.events.unshift({...b.events[0]})
  run.state=Desk.monitorState(m)
  assert.equal(run.state,'recovered')
  assert.match(Desk.incident(a).reason,/推理或 JSON/)
  assert.match(Desk.incident(a).next,/无需重跑/)
  assert.equal(Desk.workQueue(Desk.validate(db).runs).monitors,0)
  const calls=Desk.executionRows(db,now).filter(e=>e.kind==='call')
  assert.equal(calls.length,3)
  assert.equal(calls.filter(e=>e.bad)[0].lane.code,'B1')
  assert.ok(Desk.executionRows(db,now+300001).every(row=>row.stale))
  assert.equal(Desk.executionRows(db,now+86400001).length,0)
  failure.finishedAt=a.events[0].startedAt
  assert.equal(Desk.monitorState(m),'errors')
  failure.finishedAt=null
  assert.equal(Desk.monitorState(m),'errors')
  a.events.pop()
  assert.equal(Desk.monitorState(m),'errors')
  delete m.lanes
  assert.equal(Desk.monitorState(m),'errors')
})
test('并发失败取最晚结束，摘要与明细必须一致，不接收错误正文',()=>{
  const {m,a,b}=fixture()
  a.events.unshift({...b.events[0]})
  a.events.push({...a.events[1],startedAt:'2026-12-11T19:59:00Z',finishedAt:'2026-12-12T01:23:30Z'})
  m.failed24h++;a.failed++;m.buckets[4].failed++
  assert.equal(Desk.monitorState(m),'errors')
  a.events.pop()
  assert.equal(Desk.monitorState(m),'errors')
  for(const mutate of [l=>l.events[0].raw='output',l=>l.events.reverse(),l=>l.events[1].reason='something',l=>l.events[1].attempts=0,l=>l.code='B2',l=>l.calls++]) {
    const x=structuredClone(m)
    mutate(x.lanes[0])
    assert.throws(()=>Desk.monitorState(x))
  }
})
test('分钟会话替代汇总行，回执、计划与活动分开，未知状态不算失败',()=>{
  const {db,now}=fixture()
  const d=db.devices.find(d=>d.activity?.groups.length)
  const g=d.activity.groups[0]
  d.activity.timeline=[{...g,count:1,lastAt:'2026-12-12T01:18:00Z'}]
  const run=db.runs.find(r=>r.state==='unknown')
  run.startedAt='2026-12-12T01:05:00Z'
  run.recordedAt='2026-12-12T01:17:00Z'
  const rows=Desk.executionRows(Desk.validate(db),now)
  assert.equal(rows.filter(r=>r.device===d.id && r.kind==='session').length,1)
  assert.equal(rows.find(r=>r.kind==='receipt' && r.run.id===run.id).bad,false)
  assert.ok(rows.some(r=>r.kind==='job'))
  assert.ok(rows.every((r,i)=>!i||Date.parse(r.at)<=Date.parse(rows[i-1].at)))
  d.activity.timeline[0].count=g.count+1
  assert.throws(()=>Desk.validate(db))
})
test('交接清单只使用依赖类别，不改变原计划',()=>{
  const {db,now}=fixture()
  const before=structuredClone(db)
  const [codex,service]=Desk.teamRows(db,now)[0].enabled.map(Desk.migrationPlan)
  assert.match(codex.steps.join(''),/对话/)
  assert.match(service.steps.join(''),/macOS.*工作目录.*停用原计划/)
  assert.equal(service.service,true)
  assert.deepEqual(db,before)
  db.devices[0].schedules[0].jobs[0].needs.push('arbitrary text')
  assert.throws(()=>Desk.validate(db))
})

test('上游就绪、拒绝不能证明同路调用恢复',()=>{
  for(const [state,label] of [['ready','已就绪'],['rejected','已拒绝']]){
    const {m,a,b,db,now}=fixture()
    a.events.unshift({...b.events[0],state})
    assert.equal(Desk.monitorState(m),'errors')
    assert.equal(Desk.incident(a).recovered,false)
    const row=Desk.executionRows(Desk.validate(db),now).find(e=>e.event?.state===state)
    assert.equal(row.status,label)
    assert.equal(row.bad,false)
  }
})
