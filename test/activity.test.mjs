import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import Desk from '../src/model.js'
import { collect, inventory } from './reference/collect.mjs'
import { parseActivity, hermesQuery, reconcile } from './reference/activity.mjs'
import { report } from '../scripts/report.mjs'

const now = new Date().toISOString()
const stamp = Math.floor(Date.parse(now)/1000)-120
const row = 'activity|telegram|2|'+stamp+'|unknown'
const end = 'activity-end|0'
const worker = {id:'desk',name:'Lab',alias:'lab-alias',profile:'hermes',observe:true}
const scan = () => collect([worker],async()=>['crew:process','0',row,end].join('\n'))

test('活动是可选功能，旧清单不会采集新字段',async()=>{
  const d=await collect([{...worker,observe:false}],async()=>[row,end].join('\n'))
  assert.equal(d.devices[0].activity,undefined)
  assert.throws(()=>inventory([{...worker,observe:'true'}]))
  assert.throws(()=>inventory([{...worker,profile:'linux'}]))
})

test('长会话跨日更新和多条消息只统计一次，关闭时间可单独触发活动',()=>{
  // Exercise the shipped query on an in-memory database. No user state or network.
  const code=`
import sqlite3,sys,time
db=sqlite3.connect(':memory:')
now=int(time.time())
db.executescript('CREATE TABLE sessions(id TEXT,source TEXT,started_at INT,ended_at INT); CREATE TABLE messages(session_id TEXT,timestamp INT);')
db.executemany('INSERT INTO sessions VALUES(?,?,?,?)',[
 ('sensitive-id','telegram',now-172800,None),
 ('b','telegram',now-30,now-25),
 ('c','cron',now-180000,now-35),
 ('d','secret-channel',now-1,None),
 ('e','telegram',now-120000,None)])
db.executemany('INSERT INTO messages VALUES(?,?)',[('sensitive-id',now-20),('sensitive-id',now-10),('e',now-99000)])
for sql in sys.stdin.read().split(';'):
 if sql.strip():
  for r in db.execute(sql):print('|'.join(map(str,r)))
`
  const lines=execFileSync('python3',['-c',code],{input:hermesQuery,encoding:'utf8'}).trim().split('\n')
  assert.doesNotMatch(lines.join(''),/secret-channel|sensitive-id/)
  const {groups}=parseActivity(lines,'hermes',new Date().toISOString())
  assert.deepEqual(groups.map(g=>[g.channel,g.count,g.signal]).sort(),[
    ['cron',1,'closed'],['other',1,'unknown'],['telegram',2,'unknown']
  ])
})

test('没有返回完整结果和有明确的零条结果可区分',()=>{
  assert.equal(parseActivity([row],'hermes',now),null)
  assert.equal(parseActivity([],'hermes',now),null)
  assert.deepEqual(parseActivity([end],'hermes',now).groups,[])
  for (const bad of [row.replace('telegram','private'),row.replace('unknown','accepted'),row.replace('|2|','|-1|'),row.replace(String(stamp),'1700000000')]){
    assert.equal(parseActivity([bad,end],'hermes',now),null)
  }
  assert.equal(parseActivity([row,row,end],'hermes',now),null)
})

test('Windows 只保留白名单字段，受限结果和原生状态不会产生交付记录',async()=>{
  const win={...worker,profile:'openclaw'}
  const db=await collect([win],async()=>['crew:listener','private-output',row.replace('unknown','done'),'activity-end|1'].join('\r\n'))
  assert.equal(db.devices[0].activity.limited,true)
  assert.equal(Desk.activityRows(db)[0].signal,'done')
  assert.equal(db.runs.length,0)
  assert.doesNotMatch(JSON.stringify(db),/private-output|lab-alias/)
  assert.equal(parseActivity([row.replace('|2|','|101|'),end],'openclaw',now),null)
})

test('刷新替换旧快照，断线保留时间，成功读取空列表后移除过期信息',async()=>{
  const initial=await scan()
  const lost=await collect([worker],async()=>{throw Error('unreachable')})
  const stale=reconcile(initial,lost)
  assert.equal(stale.devices[0].activity.stale,true)
  assert.equal(stale.devices[0].activity.asOf,initial.devices[0].activity.asOf)
  assert.equal(initial.devices[0].activity.stale,false)
  const next=reconcile(stale,await scan())
  assert.equal(next.devices[0].activity.stale,false)
  assert.equal(Desk.activityRows(reconcile(next,next)).length,1)
  const empty=await collect([worker],async()=>end)
  assert.equal(Desk.activityRows(reconcile(stale,empty)).length,0)
  const disabled=await collect([{...worker,observe:false}],async()=>end)
  assert.equal(Desk.activityRows(reconcile(stale,disabled)).length,0)
})

test('导入活动只接受公开结构，拒绝额外正文和不支持的信号',async()=>{
  const db=await scan()
  const activity=db.devices[0].activity
  activity.groups[0].sessionId='private'
  await assert.rejects(report(db))
  delete activity.groups[0].sessionId
  activity.groups[0].signal='accepted'
  assert.throws(()=>Desk.validate(db))
})

test('入口筛选只包含对应记录，新记录排在历史快照之前',async()=>{
  const sample=Desk.validate(JSON.parse(await readFile(new URL('../examples/demo.json',import.meta.url),'utf8')))
  const tg=Desk.activityRows(sample,'telegram')
  assert.equal(tg.length,3)
  assert.equal(tg.at(-1).device.activity.stale,true)
  assert.equal(tg.filter(g=>!g.device.activity.stale).reduce((n,g)=>n+g.count,0),8)
})
