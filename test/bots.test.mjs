import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import Desk from '../src/model.js'

const sample=()=>JSON.parse(readFileSync(new URL('../examples/demo.json',import.meta.url)))
const rows=db=>Desk.teamRows(Desk.validate(db),Date.parse(db.capturedAt))
const tag='cu-abcdefabcdefabcd'
test('a single machine can represent itself or hold multiple roles without duplicating the coordinator',()=>{
  const db=sample()
  const [lead,mini,air]=rows(db)
  assert.deepEqual(Desk.botsFor(lead,0),[])
  assert.deepEqual(Desk.botsFor({...air,role:'service'},2),[])
  assert.deepEqual(Desk.botsFor(mini,1).map(b=>b.id),['main','editor'])
  assert.deepEqual(Desk.botsFor(air,1).map(b=>b.id),['main'])
  const extra={...mini.d.bots[1],id:tag}
  const roles=Desk.botsFor(mini,1,[{...mini.d.bots[0],name:'协调助手'},extra])
  assert.equal(roles[0].name,'协调助手')
  assert.equal(roles.length,3)
  assert.equal(roles[2].local,true)
  assert.equal(mini.d.bots.length,2)
})
test('bot identity is local to a device and old untagged work stays at device scope',()=>{
  const db=sample()
  const [,mini,,win]=rows(db)
  const [primary,other]=Desk.botsFor(mini,1)
  assert.equal(Desk.botRuns(db,primary).length,0)
  assert.equal(Desk.botRuns(db,Desk.botsFor(win,3)[0]).length,1)
  db.runs.push({...db.runs[0],device:'mini',id:'peer',bot:'editor'})
  assert.equal(Desk.botRuns(db,other).length,1)
  delete db.runs.at(-1).bot
  assert.equal(Desk.botRuns(db,primary).length+Desk.botRuns(db,other).length,0)
})
test('declarations, observers, stale rows and unmatched agents can never become dispatch candidates',()=>{
  const [,r]=rows(sample())
  const [b]=Desk.botsFor(r,0)
  const candidates=[{id:r.d.id,runtime:r.d.runtime}]
  assert.equal(Desk.canPrepare(r,b,candidates),true)
  for(const item of [{role:'observer'},{role:'service'},{role:'coordinator'},{expired:true},{d:{...r.d,link:'unknown'}}]){
    assert.equal(Desk.canPrepare({...r,...item},b,candidates),false)
  }
  for(const engine of ['claude','codex','openclaw','hermes'])assert.equal(Desk.canPrepare(r,{...b,engine},candidates),false)
  assert.equal(Desk.canPrepare(r,b,[]),false)
  assert.equal(Desk.canPrepare(r,b,[{...candidates[0],runtime:'OpenClaw'}]),false)
})
test('profile and receipt schemas reject extra fields and invalid bindings',()=>{
  for(const change of [
    db=>db.devices[0].bots=db.devices[1].bots,
    db=>db.devices[1].bots[0].engine='claude',
    db=>db.devices[1].bots[1].id='main',
    db=>db.devices[1].bots[1].command='input',
    db=>db.devices[1].bots[1].id=tag,
    db=>db.devices[1].bots[1].avatar=8,
    db=>db.devices[1].bots[1].engine='constructor',
    db=>db.devices[1].bots[1].role='https://example.invalid',
    db=>db.runs.at(-1).bot='main',
    db=>db.runs[0].bot='a\\b']){
    const db=sample()
    change(db)
    assert.throws(()=>Desk.validate(db))
  }
})
test('multi-target handoff emits only previews and keeps free text out of CLI arguments',()=>{
  const [,r]=rows(sample())
  const targets=Desk.botsFor(r,0).map(b=>({b,d:r.d}))
  const order={targets,project:'测试验证',task:'检查示例并总结'}
  const preview=Desk.handoff(order)
  assert.equal(preview.split('\n').filter(l=>l.startsWith('cueup plan ')).length,2)
  assert.match(preview,/--bot editor/)
  assert.doesNotMatch(preview,/--confirm|cueup send/)
  assert.throws(()=>Desk.handoff({...order,project:"abc' ; test"}))
  assert.throws(()=>Desk.handoff({...order,targets:[]}))
  assert.throws(()=>Desk.handoff({...order,targets:[{...targets[0],b:{...targets[0].b,engine:'claude'}}]}))
})


test('quick search ranks exact titles before related work without reordering the source',()=>{
  const items=[
    {title:'初稿',search:'初稿 editor 周报'},
    {title:'周报复核',search:'周报复核 editor'},
    {title:'周报',search:'周报 writer'}
  ]
  assert.deepEqual(Desk.quickMatches(items,'周报'),[items[2],items[1],items[0]])
  assert.deepEqual(Desk.quickMatches(items,'  周报   EDITOR  '),items.slice(0,2))
  assert.deepEqual(Desk.quickMatches(items,'缺失'),[])
  assert.deepEqual(Desk.quickMatches(items,''),items)
  assert.equal(Desk.quickMatches([...Array(80).fill(items[0]),items[2]],'周报')[0],items[2])
})
