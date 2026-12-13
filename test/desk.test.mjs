import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { report } from '../scripts/report.mjs'
import Desk from '../src/model.js'

function fixture(){
  return JSON.parse(readFileSync(new URL('../examples/demo.json',import.meta.url),'utf8'))
}
test('Home Assistant 只统计服务可达，地址和服务参数不进入快照',()=>{
  const db=fixture()
  const service={id:'home',name:'Home',runtime:'Home Assistant',os:'未核实',link:'reachable',check:'ha_web'}
  db.devices.push(service)
  const time=Date.parse(db.capturedAt)
  const before=Desk.overview(Desk.display(db),time)
  assert.equal(before.reached,5)
  assert.equal(before.devices.at(-1).check,'ha_web')
  assert.equal(before.schedules.sources,4)
  assert.equal(Desk.overview(db,time+300001).devices.at(-1).check,'unknown')
  for(const override of [{runtime:'Other'},{link:'unknown'},{address:'10.0.0.42'}]){
    db.devices[db.devices.length-1]={...service,...override}
    assert.throws(()=>Desk.validate(db))
  }
})
test('设备可达数、项目和待关注工作独立统计',()=>{
  assert.deepEqual(Desk.summary(Desk.validate(fixture())),{reached:4,projects:['新版本验收','行业周报','资料同步'],pending:4})
})
test('同一项目能关联多种操作系统的任务，待处理数随筛选变化',()=>{
  const db=fixture()
  const list=Desk.filter(db,'','新版本验收')
  assert.equal(list.length,3)
  assert.equal(Desk.summary(db,list).pending,1)
  assert.deepEqual(Desk.filter(db,'mini','行业周报').map(r=>r.source),['telegram'])
  assert.deepEqual(Desk.filter(db,'',null).map(r=>r.device),['air'])
})
test('没有运行记录时不自动产生模拟任务',async()=>{
  const db=fixture()
  db.runs=[]
  const page=await report(db)
  const seed=JSON.parse(page.split('id="data" type="application/json">')[1].split('</script>')[0])
  assert.deepEqual(seed.snapshot.runs,[])
  assert.equal(seed.example,false)
  assert.ok(!('sample' in seed))
  assert.doesNotMatch(page,/新版本验收|id="demo"/)
  await assert.rejects(report(null,{live:true}))
})
test('不接收重复设备、重复运行或孤立运行',()=>{
  for(const change of [x=>x.devices.push(x.devices[0]),x=>x.runs.push(x.runs[0]),x=>x.runs[0].device='elsewhere']){
    const db=fixture();change(db);assert.throws(()=>Desk.validate(db))
  }
})
test('拒绝未知字段、异常枚举与标记注入',()=>{
  for(const change of [x=>x.devices[0].extra='wrong',x=>x.devices[0].check=['cli'],x=>x.runs[0].source='constructor',x=>x.runs[0].title='</script>',x=>x.capturedAt='yesterday']){
    const db=fixture();change(db);assert.throws(()=>Desk.validate(db))
  }
})
test('验收必须有证据',()=>{
  const db=fixture()
  db.runs[0].state='accepted'
  assert.throws(()=>Desk.validate(db),/证据/)
})
test('离线演示默认无真实数据，脚本与内容安全策略匹配',async()=>{
  const html=await report()
  const code=html.split('<script>')[1].split('</script>')[0]
  const digest=createHash('sha256').update(code).digest('base64')
  assert.ok(html.includes("script-src 'sha256-"+digest+"'"))
  assert.ok(html.includes('"example":true'))
  assert.doesNotMatch(html,/id="demo"|id="snap"/)
  assert.doesNotMatch(html,/<script[^>]+src=|<link[^>]+href=/i)
})
