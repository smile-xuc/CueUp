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
