import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import D from '../src/model.js'
import T from '../src/task-model.js'
import Q from '../src/dialogue-model.js'
import Speech from '../src/dictation.js'

function fixture(){
  const snapshot=D.display(JSON.parse(readFileSync(new URL('../examples/demo.json',import.meta.url))))
  const now=Date.parse(snapshot.capturedAt)
  const rows=D.teamRows(snapshot,now).map((r,i)=>({...r,bots:D.botsFor(r,i)}))
  const candidates=rows.filter(r=>r.role==='worker').map(r=>({id:r.d.id,runtime:r.d.runtime,compute:'cloud'}))
  return {snapshot,now,rows,items:T.collect(snapshot,now),live:true,example:false,candidates,
    eligible:(r,b)=>!!b&&D.canPrepare(r,b,candidates),expired:()=>false,problem:()=>'',version:()=> 'v1.2.3'}
}
const task=ctx=>ctx.items.find(t=>t.title==='订阅源同步')

test('recent conversations use local visits, drafts and unread reports without repeating a pin or device',()=>{
  const ctx=fixture(),pin=Q.focusTask(task(ctx))
  const room=(scope,visit)=>({scope,visit,messages:[{}]})
  const older=room({id:'linux'},1),draft={...room({id:'mini'},5),draft:'草稿',messages:[]}
  const recent=room({id:'mini',bot:'editor'},3)
  const rooms=[room({},6),older,draft,recent,room(pin,7),room({id:'deleted'},8),room({...pin,id:'studio'},9),
    {...room({id:'win'},10),messages:[]}]
  ctx.pins=[pin.task,'removed']
  const picked=Q.shortcuts(ctx,rooms,new Set([older]))
  assert.deepEqual(picked.pinned,[pin])
  assert.deepEqual(picked.recent,[older.scope,draft.scope,recent.scope])
  assert.deepEqual(picked.devices.map(r=>r.d.id),['studio','air','win'])
  assert.deepEqual(Q.shortcuts(ctx,[],new Set()).recent,[])
})
test('the right column follows the actual local answer and separates future times from successful runs',()=>{
  const ctx=fixture(),scope={id:'mini'}
  const work=text=>Q.relatedWork(ctx,scope,Q.answer(ctx,scope,text).view)
  const today=work('今天完成了哪些计划？'),next=work('接下来做什么？')
  assert.deepEqual(today.map(g=>g.title),['今日成功的计划'])
  assert.deepEqual(next.map(g=>g.title),['接下来的计划'])
  assert.ok(next[0].rows.every(({t,kind,when})=>t.d.id==='mini'&&kind==='upcoming'&&Date.parse(when)>ctx.now))
  assert.ok(today[0].rows.every(({t,kind,when})=>t.d.id==='mini'&&kind==='done'&&Date.parse(when)<=ctx.now))
  const first=next[0].rows[0]
  assert.notEqual(first.when,today[0].rows.find(r=>r.t.id===first.t.id).when)
  assert.equal(work('正在执行什么？').length,0)
  assert.deepEqual(Q.relatedWork(ctx,{},'running').flatMap(g=>g.rows.map(r=>r.t.status)),['running'])
  ctx.expired=()=>true
  assert.deepEqual(work('今天完成了什么'),[])
  assert.deepEqual(work('下一项计划'),[])
})
test('candidate and version views reuse the question scope and respect availability and inference location',()=>{
  const ctx=fixture()
  const machines=(q,scope={})=>Q.relatedWork(ctx,scope,Q.answer(ctx,scope,q).view).flatMap(g=>g.rows.map(r=>r.device.d.id))
  assert.deepEqual(machines('谁有空？'),['mini','win'])
  assert.deepEqual(machines('谁有本地算力能接单？'),[])
  ctx.candidates[0].compute='lan'
  assert.deepEqual(machines('谁有本地算力能接单？'),['mini'])
  ctx.expired=id=>id==='mini'
  assert.deepEqual(machines('谁有空？'),['win'])
  assert.deepEqual(machines('什么版本？',{id:'air'}),['air'])
  ctx.eligible=()=>false
  assert.deepEqual(machines('谁有空？'),[])
})
test('a bot only shows its own work and explicitly linked monitor, a task can show related project work',()=>{
  const ctx=fixture(),bot={id:'win',bot:'main'},t=task(ctx)
  const rows=(scope,view)=>Q.relatedWork(ctx,scope,view).flatMap(g=>g.rows.map(r=>r.t))
  assert.deepEqual(rows(bot).map(t=>t.title),['确认 Edge 测试范围'])
  assert.deepEqual(rows({id:'mini',bot:'editor'}),[])
  ctx.watchFor=()=>t.run
  assert.deepEqual(rows(bot,'issues'),[t])
  assert.deepEqual(rows({id:'mini',bot:'editor'},'issues'),[])
  const selected=Q.focusTask(t)
  assert.deepEqual(rows(selected).map(t=>t.title),['订阅源同步','网页资料同步'])
  assert.deepEqual(rows({...selected,id:'mini'}),[])
  ctx.deferred=x=>x.id===t.id
  assert.ok(!rows({id:'win'}).includes(t))
  assert.ok(rows({id:'win'},'issues').includes(t))
  t.ambiguous=true
  assert.ok(!rows({id:'win'},'issues').includes(t))
})
test('linked receipts have a single place even if they also share the project',()=>{
  const ctx=fixture(),source=task(ctx)
  const run={source:'desk',id:'linked',bot:'main',context:{batch:'a'.repeat(32),origin:source.id},recordedAt:ctx.snapshot.capturedAt}
  const receipt={...source,id:'receipt',run,status:'review'}
  ctx.items.push(receipt)
  const groups=Q.relatedWork(ctx,Q.focusTask(source))
  assert.deepEqual(groups.map(g=>g.title),['当前工作','关联记录','同项目 · 资料同步'])
  assert.equal(groups.flatMap(g=>g.rows).filter(r=>r.t===receipt).length,1)
  assert.deepEqual(Q.relatedWork(ctx,Q.focusTask(source),'receipts')[0].rows.map(r=>r.t),[receipt])
  assert.deepEqual(Q.relatedWork(ctx,{id:'mini'},'receipts'),[])
})

test('a named device, bot, team or job sets a distinct conversation context',()=>{
  const ctx=fixture(),mini={id:'mini'}
  assert.deepEqual(Q.resolve(ctx,mini,'＠测试工程师 现在忙吗').scope,{id:'win',bot:'main'})
  assert.deepEqual(Q.resolve(ctx,mini,'测试机版本').scope,{id:'win'})
  assert.deepEqual(Q.resolve(ctx,mini,'全队状态').scope,{})
  assert.deepEqual(Q.resolve(ctx,mini,'它接下来做什么').scope,mini)
  assert.deepEqual(Q.resolve(ctx,mini,'订阅源同步怎么了').scope,Q.focusTask(task(ctx)))
  assert.notEqual(Q.key(mini),Q.key({id:'mini',bot:'main'}))
  for(const q of ['@不存在 重跑','测试机和资料助手','资料助手 订阅源同步','测试机和资料研究员']){
    assert.ok(Q.resolve(ctx,mini,q).error,q)
  }
  ctx.items.push({...task(ctx),id:'duplicate'})
  assert.ok(Q.resolve(ctx,{},'订阅源同步失败').error)
})
test('answers come from the snapshot, with separate schedule, version and activity evidence',()=>{
  const ctx=fixture()
  const ask=text=>Q.answer(ctx,{id:'mini'},text).text
  assert.match(ask('今天完成了什么'),/今日成功 2/)
  assert.match(ask('下一项计划是什么'),/检查资料库更新/)
  assert.match(ask('什么版本'),/Hermes v1.2.3/)
  assert.match(Q.answer(ctx,{},'今天谁还在跑任务').text,/正在执行/)
  assert.match(Q.answer(ctx,{id:'air'},'这台机器怎么了').text,/未确认/)
  assert.match(Q.answer(ctx,{},'谁能接单').text,/资料助手/)
  assert.doesNotMatch(Q.answer(ctx,{},'谁有本地算力能接单').text,/资料助手/)
  ctx.candidates.forEach(c=>{c.dueSoon=true})
  assert.match(Q.answer(ctx,{},'谁有空').text,/没有符合/)
  ctx.expired=()=>true
  assert.match(ask('忙吗'),/待刷新/)
})
test('a failed lane is explained, a status-only job is not given a fictitious cause',()=>{
  const ctx=fixture(),t=task(ctx),scope=Q.focusTask(t)
  const r=Q.answer(ctx,scope,'帮我看看为什么失败')
  assert.deepEqual(r.refs,[t.id])
  assert.match(r.text,/B1.*超时.*尝试 1 次/)
  assert.equal(r.plan,undefined)
  const job=ctx.items.find(i=>i.job?.result==='error'&&i.status==='attention')
  assert.match(Q.answer(ctx,Q.focusTask(job),'失败原因').text,/只上报了失败状态/)
  assert.match(Q.answer(ctx,{id:'win'},'帮我修一下').text,/哪一项/)
  assert.equal(Q.answer(ctx,{id:'win'},'帮我看看测试机在执行什么').plan,undefined)
})
test('handoffs quote the source, preserve explicit restrictions and recheck the target',()=>{
  const ctx=fixture(),t=task(ctx),scope=Q.focusTask(t),input='帮我修一下，别动定时任务'
  const a=Q.answer(ctx,scope,input).plan
  assert.equal(a.preferred.device,'win')
  assert.equal(a.origin,t.id)
  assert.ok(a.body.startsWith(input))
  assert.match(a.body,/B1.*超时/)
  t.stamp='changed'
  assert.notEqual(Q.plan(ctx,scope,input).plan.stamp,a.stamp)
  assert.equal(Q.plan(ctx,scope,'仅用本地算力帮我修复').plan,undefined)
  assert.equal(Q.plan(ctx,scope,'a'.repeat(1600)).plan,undefined)
  assert.equal(Q.plan({...ctx,live:false},scope,input).plan,undefined)
  assert.equal(Q.plan({...ctx,eligible:()=>false},scope,input).plan,undefined)
  assert.equal(Q.plan({...ctx,expired:()=>true},scope,input).plan,undefined)
  for(const id of ['studio','air','linux','gone'])assert.equal(Q.plan(ctx,{id},input).plan,undefined)
  ctx.items=[]
  assert.equal(Q.plan(ctx,scope,input).plan,undefined)
})
test('one named device is enough for an explicit live check, a preview never starts a check',()=>{
  const ctx=fixture(),d=ctx.rows.find(r=>r.d.id==='win').d
  for(const text of ['帮我查一下测试机是否在线','核实测试机的连接','检查测试机运行状态']){
    const {scope}=Q.resolve(ctx,{},text)
    assert.deepEqual(Q.answer(ctx,scope,text),{inspect:d})
    assert.equal(Q.answer({...ctx,live:false},scope,text).inspect,undefined)
  }
  assert.equal(Q.answer(ctx,{},'查一下是否在线').inspect,undefined)
  const pending={...ctx,inspecting:['win']}
  assert.match(Q.answer(pending,{},'后台任务进度').text,/测试机 · 正在检查连接/)
  assert.doesNotMatch(Q.answer(pending,{id:'mini'},'后台任务进度').text,/测试机/)
  for(const text of ['不要刷新连接','只看快照，看看在线状态','查一下任务执行情况','怎么检查状态','查一下并升级服务']){
    assert.equal(Q.answer(ctx,{id:'win'},text).inspect,undefined)
  }
  assert.equal(Q.answer(ctx,{id:'win'},'帮我去查一下项目的兼容性').plan?.preferred.device,'win')
  const result={id:'win',check:'listener',link:'reachable',checkedAt:ctx.snapshot.capturedAt}
  assert.match(Q.checked(d,result,()=>''),/连接正常.*端口监听/)
  assert.match(Q.checked(d,{...result,error:'timeout'},()=>'本轮超时'),/未确认连接。\n本轮超时/)
  assert.throws(()=>Q.checked(d,{...result,id:'other'}))
})
test('a receipt returns to its sending room just once per phase, never an unrelated room',()=>{
  const cue='a'.repeat(32),batch='b'.repeat(32),owner={}
  const routes=new Map([[cue,{owner,targets:new Set(['win:main']),seen:new Map()}]])
  const run={source:'desk',device:'win',bot:'main',id:'one',context:{batch,cue},state:'waiting'}
  for(const wrong of [{bot:'other'},{source:'telegram'},{device:'mini'},{context:{batch}}]){
    assert.equal(Q.routeReceipt(routes,{run:{...run,...wrong}}),undefined)
  }
  assert.equal(Q.routeReceipt(routes,{run}),owner)
  assert.equal(Q.routeReceipt(routes,{run}),undefined)
  assert.equal(Q.routeReceipt(routes,{run:{...run,id:'two',context:{cue,batch:'c'.repeat(32)}}}),undefined)
  assert.equal(Q.routeReceipt(routes,{run:{...run,state:'review'}}),owner)
  assert.equal(Q.routeReceipt(routes,{run}),undefined)
})
test('background receipts stay local and only relate to the matching scope or original task',()=>{
  const ctx=fixture(),source=task(ctx)
  assert.equal(Q.receipts(ctx,{}).length,0)
  assert.match(Q.answer(ctx,{},'后台任务进度').text,/没有会话派单回执/)
  const d=ctx.rows.find(r=>r.d.id==='mini').d
  const run={source:'desk',bot:'main',context:{batch:'a'.repeat(32),origin:source.id},recordedAt:ctx.snapshot.capturedAt}
  const receipt={d,id:'synthetic',run,status:'waiting',label:'等回复'}
  ctx.items.push(receipt,{...receipt,id:'unrelated',run:{...run,source:'telegram'}})
  assert.deepEqual(Q.receipts(ctx,{id:'mini',bot:'main'}),[receipt])
  assert.deepEqual(Q.receipts(ctx,{id:'mini',bot:'editor'}),[])
  assert.deepEqual(Q.receipts(ctx,{id:'win'}),[])
  const status=()=>Q.answer(ctx,Q.focusTask(source),'刚才派的任务怎么样了')
  assert.deepEqual(status().refs,['synthetic'])
  assert.match(status().text,/等待回复，执行状态未确认/)
  receipt.status='review'
  assert.match(status().text,/待验收/)
  receipt.status='attention'
  assert.match(status().text,/结果未明/)
  assert.equal(status().model,undefined)
  assert.equal(status().plan,undefined)
})
test('only an unanswered question or an explicit request suggests the optional model',()=>{
  const ctx=fixture()
  for(const q of ['是','确认','否','好的','看一下屏幕','远程桌面','有哪些异常']){
    const a=Q.answer(ctx,{},q)
    assert.ok(a.text)
    assert.equal(a.model,undefined)
    assert.equal(a.plan,undefined)
  }
  assert.deepEqual(Q.answer(ctx,{},'问模型：谁适合做这个？'),{model:true})
  assert.deepEqual(Q.answer(ctx,{},'给这个功能起个名字'),{model:true})
})

function voice({local=false,secure=true,supported=true,check,text='今天看原稿吧',range=[3,5]}={}){
  const seen={states:[],text,instances:[]}
  class Rec {
    static available(params){
      assert.deepEqual(params,{langs:['zh-CN'],processLocally:true})
      return check?check():(local?'available':'unavailable')
    }
    get processLocally(){return this.local}
    set processLocally(v){this.local=v}
    constructor(){seen.instances.push(this)}
    start(){this.started=true}
    stop(){this.stopped=true}
    abort(){this.aborted=true}
  }
  const api=Speech.create({secure,Recognition:supported?Rec:null,
    read:()=>({text:seen.text,start:range[0],end:range[1]}),write:value=>{seen.text=value},
    state:(phase,message)=>seen.states.push([phase,message])})
  return {api,seen}
}
const result=(text,isFinal)=>({results:[Object.assign([{transcript:text}],{isFinal})]})

test('on-device dictation previews interim words, replaces the selection and leaves an editable draft',async()=>{
  const {api,seen}=voice({local:true})
  await api.start()
  const rec=seen.instances[0]
  assert.equal(rec.processLocally,true)
  assert.equal(rec.lang,'zh-CN')
  assert.equal(rec.started,true)
  rec.onresult(result('测',false))
  assert.equal(seen.text,'今天看测吧')
  api.stop()
  assert.equal(rec.stopped,true)
  rec.onresult(result('测试机',true))
  rec.onend()
  assert.equal(seen.text,'今天看测试机吧')
  assert.equal(api.active(),false)
  assert.equal(seen.states.at(-1)[0],'idle')
})
test('browser-managed recognition always waits for one explicit decision and discards late events',async()=>{
  const {api,seen}=voice()
  await api.start()
  assert.equal(seen.states.at(-1)[0],'permission')
  assert.equal(seen.instances.length,0)
  api.cancel()
  api.allow()
  assert.equal(seen.instances.length,0)
  await api.start()
  api.allow()
  const rec=seen.instances[0],late=rec.onresult
  late(result('未完成',false))
  api.cancel()
  assert.equal(rec.aborted,true)
  assert.equal(seen.text,'今天看原稿吧')
  seen.text='其他设备'
  late(result('迟到的转写',true))
  assert.equal(seen.text,'其他设备')
  await api.start()
  assert.equal(seen.instances.length,1)
  api.cancel()
})
test('permission denial, missing microphone, dropped service or excess length preserve the typed draft',async()=>{
  for(const error of ['not-allowed','audio-capture','network','no-speech','overflow']){
    const {api,seen}=voice({local:true})
    await api.start()
    const rec=seen.instances[0]
    if(error==='overflow'){
      rec.onresult(result('好'.repeat(1600),true))
      rec.onend()
    }else rec.onerror({error})
    assert.equal(seen.text,'今天看原稿吧')
    assert.equal(api.active(),false)
    assert.ok(seen.states.at(-1)[1])
  }
})
test('insecure or unsupported contexts and stale capability checks cannot start the mic',async()=>{
  for(const options of [{secure:false},{supported:false}]){
    const {api,seen}=voice(options)
    await api.start()
    assert.equal(seen.instances.length,0)
    assert.match(seen.states.at(-1)[1],/键盘听写/)
  }
  let done
  const {api,seen}=voice({check:()=>new Promise(resolve=>{done=resolve})})
  const start=api.start()
  api.cancel()
  done('available')
  await start
  assert.equal(seen.instances.length,0)
})
