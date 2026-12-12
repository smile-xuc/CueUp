import test from 'node:test'
import assert from 'node:assert/strict'
import { dispatch } from './reference/cueup.mjs'
import { collect } from './reference/collect.mjs'
import { withProjects } from './reference/projects.mjs'
import { reconcile } from './reference/activity.mjs'
import { receipts } from './reference/receipts.mjs'
import Desk from '../src/model.js'

const rows=[
  {id:'research',name:'Lab',alias:'research-mac',profile:'hermes',dispatch:true},
  {id:'test',name:'Test',alias:'test-pc',profile:'openclaw',dispatch:true}
]
const snapshot=()=>collect(rows,async()=>'crew:unknown')
const info={id:'sync',title:'Source A',project:'Sync',device:'research'}
const sample={asOf:'2026-01-01T01:00:00Z',fresh:2,total:2,windowMinutes:10,
  lastInputAt:'2026-01-01T00:57:00Z',lastFinishedAt:null,calls24h:4,failed24h:0}
const now=Date.parse(sample.asOf)
const scan=async (metrics,clock=now)=>withProjects(await snapshot(),[{...info,read:async()=>metrics}],clock)

test('多个项目读数分开校验，未知字段与错误不会从读数传给页面',async()=>{
  const db=await withProjects(await snapshot(),[
    {...info,read:async()=>sample},
    {...info,id:'b',device:'test',read:async()=>({...sample,content:'sensitive'})},
    {...info,id:'c',read:async()=>{throw Error('sensitive')}}
  ],now)
  assert.deepEqual(db.runs.map(r=>r.state),['current','unknown','unknown'])
  assert.doesNotMatch(JSON.stringify(db),/sensitive/)
  assert.equal(Desk.summary(db).pending,2)
  assert.equal((await scan({...sample,fresh:1})).runs[0].state,'delayed')
  assert.equal((await scan({...sample,failed24h:2})).runs[0].state,'errors')
  for (const invalid of [{fresh:5},{windowMinutes:0},{failed24h:6},{lastInputAt:null},{calls24h:-1}]){
    assert.equal((await scan({...sample,...invalid})).runs[0].metrics,null)
  }
  const wrong=structuredClone(db)
  wrong.runs[0].state='accepted'
  wrong.runs[0].evidence='unverified'
  assert.throws(()=>Desk.validate(wrong))
})

test('过期、失联与恢复只保留同一项目同一设备的最后一次有效读数',async()=>{
  const first=await scan(sample)
  const failed=await scan(null)
  const stale=reconcile(first,failed)
  assert.equal(stale.runs[0].state,'stale')
  assert.equal(stale.runs[0].metrics.asOf,sample.asOf)
  assert.equal((await scan(sample,now+300001)).runs[0].state,'stale')
  assert.deepEqual(reconcile(stale,first),first)
  failed.runs[0].project='Another project'
  assert.equal(reconcile(first,failed).runs[0].metrics,null)
})

test('预览不连接节点，派单要求设备授权、明确确认和有效的标准输入',async()=>{
  let calls=0
  const execute=()=>{calls++;return 'response'}
  const send=['send','research','--confirm']
  assert.deepEqual(await dispatch(rows,['plan','research'],[],execute),{id:'research',profile:'hermes',enabled:true})
  for(const args of [['send','research'],[...send,'extra'],['send','wrong','--confirm'],['plan','research','extra']]){
    await assert.rejects(dispatch(rows,args,['hello'],execute))
  }
  for(const input of [[],['  '],['a\0b'],['中'.repeat(2800)],[Buffer.from([255])]]){
    await assert.rejects(dispatch(rows,send,input,execute))
  }
  for(const dispatchValue of [undefined,false,'true']){
    await assert.rejects(dispatch([{...rows[0],dispatch:dispatchValue}],send,['hello'],execute))
  }
  assert.equal(calls,0)
})

test('任务只通过标准输入传递，OpenClaw 每次独立会话，回复不包含运行元数据',async()=>{
  const prompt='摘录 "\n $HOME & | $(echo unexpected) %PATH%'
  const commands=[]
  const events=[]
  const execute=async(args,body)=>{
    assert.equal(body,prompt)
    assert.ok(!args.join(' ').includes('unexpected'))
    assert.ok(!args.join(' ').includes('--deliver'))
    commands.push(args.at(-1))
    return args.at(-2)==='research-mac'?'ok':JSON.stringify({status:'ok',result:{payloads:[{text:'ok'}],metadata:'private'}})
  }
  for(const id of ['research','test','test']){
    const result=await dispatch(rows,['send',id,'--confirm'],[prompt],execute,(...args)=>events.push(args))
    assert.equal(result.reply,'ok')
    assert.deepEqual(events.at(-1),[result.receipt,id,'reply'])
    assert.doesNotMatch(JSON.stringify(result),/private/)
  }
  assert.match(commands[0],/hermes chat --query-file - --oneshot --quiet/)
  assert.match(commands[1],/agent:main:cueup-[a-f0-9-]+ --message-file - --json/)
  assert.notEqual(commands[1],commands[2])
  assert.doesNotMatch(JSON.stringify(events),/unexpected|ok|private/)
  assert.deepEqual(events.map(e=>e[2]),['start','reply','start','reply','start','reply'])
})

test('结果不明时不自动重试',async()=>{
  let calls=0
  const phases=[]
  await assert.rejects(dispatch(rows,['send','test','--confirm'],['x'],async()=>{calls++;return '{}'},(_id,_dev,phase)=>phases.push(phase)))
  assert.deepEqual(phases,['start','unknown'])
  assert.equal(calls,1)
})

test('回执与原聊天分离，超时降为待核实，收到回复只进入待验收',async()=>{
  const db=await snapshot()
  const id='a'.repeat(32)
  const line=(phase,extra={})=>JSON.stringify({id,device:'research',at:now,phase,...extra})+'\n'
  const start=line('start')
  assert.equal(receipts(db,start,now).runs[0].state,'waiting')
  assert.equal(receipts(db,start,now+301000).runs[0].state,'unknown')
  assert.equal(receipts(db,start,now+86400001).runs.length,0)
  const input=start+line('reply',{device:'test'})+line('accepted')+line('reply',{message:'private'})
  assert.equal(receipts(db,input,now).runs[0].state,'waiting')
  const actual=receipts(db,input+line('reply'),now)
  assert.equal(actual.runs.length,1)
  assert.equal(actual.runs[0].state,'review')
  assert.equal(actual.runs[0].project,null)
  assert.doesNotMatch(JSON.stringify(actual),/private/)
})
