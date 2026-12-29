import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import D from '../src/model.js'
import M from '../src/task-model.js'
import O from '../src/organizer.js'

const sample=()=>D.display(JSON.parse(readFileSync(new URL('../examples/demo.json',import.meta.url))))
const rows=db=>M.collect(db,Date.parse(db.capturedAt))
const id=()=>randomUUID().replaceAll('-','')
test('reading an incident is independent of acknowledgement and delayed work wakes on time',()=>{
  const t=rows(sample()).find(t=>t.status==='attention')
  const first=O.sync(null,t,500)
  assert.equal(first.unread,true)
  const read={...first,unread:false}
  const groups=O.buckets([t],{[t.id]:read})
  assert.equal(groups.unread.length,0)
  assert.equal(groups.need.length,1)
  const snooze={...read,until:1000}
  const later=O.sync(snooze,t,999)
  assert.deepEqual(later,snooze)
  assert.deepEqual(O.buckets([t],{[t.id]:later}),{need:[],all:[],unread:[],later:[t]})
  const woken=O.sync(later,t,1000)
  assert.equal(woken.until,0)
  assert.ok(woken.unread&&woken.remind)
  assert.equal(O.sync({...woken,unread:false},t,1001).unread,false)
})
test('only new evidence breaks snooze early and stale observations do not forge updates',()=>{
  const t=rows(sample()).find(t=>t.status==='running')
  const later={...O.sync(null,t,1),until:100}
  for(const status of ['stale','running','waiting','planned']){
    const record=O.sync(later,{...t,status,stamp:status},2)
    assert.equal(record.until,100)
  }
  for(const status of ['review','attention']){
    const event={...t,stamp:status,status}
    const r=O.sync(later,event,2)
    assert.equal(r.until,0)
    assert.ok(r.unread)
    const old=O.sync({...r,unread:false,until:30},{...t,status:'stale'},3)
    assert.equal(O.sync(old,event,4).until,30)
    assert.equal(O.sync(old,{...event,stamp:'new failure'},4).until,0)
  }
})
test('reorder and resize do not change active task, topology or recent order',()=>{
  const items=rows(sample()),s=M.restore({},items)
  const [a,b,c]=items.map(t=>t.id)
  M.activate(s,a);M.activate(s,b);M.split(s,c)
  O.move(s,c,a,false)
  assert.deepEqual(s.tabs,[c,a,b])
  assert.deepEqual([s.active,s.anchor,...s.recent],[c,b,c,b,a])
  assert.deepEqual(O.layout({axis:'bad',ratio:500}),{axis:'x',ratio:70})
  assert.deepEqual(O.layout({axis:'y',ratio:37}),{axis:'y',ratio:37})
})
test('a batch has linked receipts and branches without exposing a runtime session',()=>{
  const db=sample(),origin=rows(db)[0]
  const first={...db.runs[0],id:'cli-'+id(),state:'review',context:{batch:id(),kind:'run',origin:origin.id,comparison:'different'}}
  const second={...first,id:'cli-'+id(),device:'mini'}
  const third={...first,id:'cli-'+id(),context:{batch:id(),kind:'branch',parent:first.id.slice(4)}}
  db.runs.push(first,second,third)
  D.validate(db)
  const items=rows(db),t=items.find(x=>x.run?.id===first.id)
  assert.deepEqual(O.related(t,items).map(x=>x.id),[origin.id,M.runKey(second),M.runKey(third)])
  assert.ok(O.reference(t).includes(t.id))
  for(const invalid of [{session:id()},{batch:'..'},{kind:'resume'},{parent:id()},{comparison:'unstated'},{origin:'x'},{detached:'true'}]){
    const bad=structuredClone(db)
    Object.assign(bad.runs.at(-3).context,invalid)
    assert.throws(()=>D.validate(bad))
  }
})
test('multitarget and thread handoffs are preview-only and never substitute a bot',()=>{
  const db=sample(),[,row]=D.teamRows(db,Date.parse(db.capturedAt))
  const targets=D.botsFor(row,0).map(b=>({d:row.d,b}))
  const origin=rows(db)[0].id,task='排查样例'
  const preview=D.handoff({targets,origin,task})
  assert.match(preview,/cueup run mini:main mini:editor --for [0-9a-f]{16} --detach\n/)
  assert.doesNotMatch(preview,/--confirm/)
  const thread={kind:'resume',device:'mini',bot:'main',receipt:id()}
  const only={targets:[targets[0]],task,thread}
  const cue=id()
  assert.ok(D.handoff({...only,cue}).includes('--cue '+cue+' --detach'))
  assert.throws(()=>D.handoff({...only,cue:'not a reference'}))
  for(const kind of ['resume','branch']){
    const text=D.handoff({...only,thread:{...thread,kind}})
    assert.ok(text.includes('cueup '+kind+' '+thread.receipt+' --detach\n'))
    assert.doesNotMatch(text,/--confirm/)
  }
  assert.throws(()=>D.handoff({...only,targets}))
  assert.throws(()=>D.handoff({...only,targets:[targets[1]]}))
  assert.throws(()=>D.handoff({...only,origin:'a; echo'}))
  assert.throws(()=>D.handoff({...only,thread:{...thread,receipt:'other'}}))
})
test('portable encrypted layouts reject tampering, drop drafts and match by task identity',async()=>{
  const db=sample(),items=rows(db),[a,b]=items
  const notices={[a.id]:{...O.sync(null,a,0),until:500,extra:'discard me'}}
  const bundle=O.pack({tabs:[a.id,b.id],active:b.id,draft:'discard me'},items,notices,{axis:'y',ratio:62},db)
  assert.ok(!JSON.stringify(bundle).includes('discard me'))
  const phrase=randomUUID()
  const file=await O.seal(bundle,phrase)
  assert.ok(!Buffer.from(file).includes(a.title))
  const restored=await O.unseal(file,phrase)
  D.validate(restored.snapshot)
  assert.deepEqual(restored.view,bundle.view)
  assert.deepEqual(M.restore(restored.state,[a]).tabs,[a.id])
  await assert.rejects(O.unseal(file,randomUUID()))
  file[file.length-1]^=1
  await assert.rejects(O.unseal(file,phrase))
  await assert.rejects(O.seal(bundle,'short'))
})

test('验收只对照同一批次的独立目标，不把一致的回答视为通过',()=>{
  const batch=id()
  const item=(device,version,check='pass')=>({d:{id:device,name:device},run:{source:'desk',bot:'main',id:'cli-'+id(),device,state:'review',project:'Example',context:{kind:'run',batch,expected:2,comparison:'same',report:version?{version,check}:undefined}}})
  const a=item('lab','1.0.0'),b=item('desk','1.1.0','fail'),other=item('other','1.0.0')
  other.run.context.batch=id()
  assert.match(O.acceptance(a,[a,other]).label,/缺 1/)
  assert.match(O.acceptance(a,[a,b]).label,/版本不一致.*未通过/)
  assert.match(O.acceptance(a,[a,item('lab','1.0.0')]).label,/冲突/)
  assert.match(O.acceptance(a,[a,item('desk')]).label,/缺 1/)
  assert.match(O.acceptance(a,[a,item('desk','1.0.0')]).label,/待验收/)
  assert.equal(a.run.state,'review')
})

test('导入验收报告只接受有限版本和通过或失败，拒绝附带正文',()=>{
  const db=sample(),base=db.runs[0]
  const r={...base,id:'cli-'+id(),state:'review',context:{kind:'run',batch:id(),expected:2,report:{version:'1.2.3',check:'pass'}}}
  db.runs.push(r)
  D.validate(db)
  for(const report of [{version:'01.2.3'},{version:'1.2.3-foo'},{check:'approved'},{text:'raw'}]){
    const bad=structuredClone(db)
    Object.assign(bad.runs.at(-1).context.report,report)
    assert.throws(()=>D.validate(bad))
  }
  r.state='accepted'
  assert.throws(()=>D.validate(db))
})
