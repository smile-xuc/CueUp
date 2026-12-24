import test from 'node:test'
import assert from 'node:assert/strict'
import nav from '../src/navigation.js'
import D from '../src/model.js'

test('the two everyday choices are distinct and advanced tools have one home each',()=>{
  assert.deepEqual(nav.primary.map(item=>item.id),['inbox','tasks'])
  const ids=nav.groups.flatMap(g=>g.items.map(t=>t.id))
  assert.deepEqual(ids.sort(),['activity','addBot','devices','projects','records','schedules','showGuide','sideBoard'])
  assert.equal(new Set(nav.destinations.map(d=>d.id)).size,nav.destinations.length)
  for(const item of nav.destinations){
    assert.ok(item.sub)
    assert.equal(nav.command('打开'+item.title),item.id)
    for(const alias of item.aliases)assert.equal(nav.command('进入'+alias),item.id)
  }
})
test('familiar names work for local navigation and command search',()=>{
  const entries=nav.destinations.map(item=>({...item,search:[item.title,item.sub,...item.aliases].join(' ').toLowerCase()}))
  for(const [text,id] of [['工作模式','tasks'],['工作收件箱','inbox'],['调度中心','overview'],['定时任务','schedules'],['协作关系网','sideBoard']]){
    assert.equal(D.quickMatches(entries,text)[0]?.id,id)
    assert.equal(nav.command('帮我打开 '+text+'。'),id)
  }
  assert.equal(nav.command('谁在帮谁？'),'sideBoard')
  assert.equal(nav.command('看看留言板'),'sideBoard')
})
test('questions, drafts, commands with extra instructions and approvals stay out of navigation',()=>{
  for(const text of ['定时任务','定时任务为什么失败','切换到测试机','打开定时任务然后删除','打开收件箱并标为已读','别打开留言板','是','请执行任务','打开constructor']){
    assert.equal(nav.command(text),undefined)
  }
})
