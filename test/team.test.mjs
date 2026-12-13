import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import Desk from '../src/model.js'

const sample=()=>JSON.parse(readFileSync(new URL('../examples/demo.json',import.meta.url)))
const now=new Date(2030,5,12,0,7).valueOf()
const at=minutes=>new Date(now+minutes*60000).toISOString()
const job=(title,result,last,next)=>({title,rate:'custom',mode:'enabled',result,lastAt:last===null?null:at(last),nextAt:next===null?null:at(next)})
function db(){
  return {schema:1,capturedAt:at(0),devices:[{id:'demo',name:'Example',runtime:'Hermes',os:'macOS',link:'reachable',check:'process',
    schedules:[{source:'hermes',asOf:at(0),stale:false,jobs:[
      job('yesterday','ok',-8,12),job('today','ok',-6,5),job('now','running',-1,null),
      job('later','unknown',null,120),job('past','error',-2,-1),job('no clock','ok',null,null),
      {...job('retry','error',-1,11),previousSuccessAt:at(-2)},job('future','ok',3,null)
    ]}]}],runs:[]}
}
test('工作列表使用本地自然日，过期、缺少时间和未来时间均不计成功，保留重试前的成功记录',()=>{
  const data=Desk.validate(db())
  const [row]=Desk.teamRows(data,now)
  assert.deepEqual(row.done.map(j=>j.title),['retry','today'])
  assert.deepEqual(row.running.map(j=>j.title),['now'])
  assert.deepEqual(row.upcoming.map(j=>j.title),['today','retry','yesterday','later'])
  assert.equal(row.failed.length,2)
  data.devices[0].schedules[0].stale=true
  assert.equal(Desk.teamRows(data,now)[0].done.length,0)
  data.devices[0].schedules[0].stale=false
  const [stale]=Desk.teamRows(data,now+300001)
  assert.ok(stale.stale && !stale.available && !stale.done.length && !stale.running.length && !stale.upcoming.length)
})
test('会话时间、等待回复、项目监测和收到回复都不等于已执行任务',()=>{
  const data=sample()
  const rows=Desk.teamRows(data,Date.parse(data.capturedAt))
  assert.equal(rows[0].role,'coordinator')
  assert.equal(rows.find(r=>r.d.id==='win').waiting.length,1)
  assert.deepEqual(rows.flatMap(r=>r.running.map(x=>x.device)),['linux'])
  assert.ok(rows.flatMap(r=>r.done).every(j=>j.source!=='monitor' && j.source!=='desk'))
  const [d]=data.devices
  delete d.node
  assert.equal(Desk.teamRows(Desk.display(data),Date.parse(data.capturedAt))[0].role,'coordinator')
})
test('角色、算力和版本只接受限定的摘要值，不能注入连接参数或把调度机变成工作机',()=>{
  for(const change of [{role:'worker'},{role:'service'},{compute:'lan'},{compute:'other'},{version:'not a version'},{versionAt:null},{endpoint:'not allowed'}]){
    const data=sample()
    Object.assign(data.devices[0].node,change)
    assert.throws(()=>Desk.validate(data))
  }
  const data=db()
  data.devices[0].schedules[0].jobs[0].previousSuccessAt=at(1)
  assert.throws(()=>Desk.validate(data))
})
