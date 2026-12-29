import test from 'node:test'
import assert from 'node:assert/strict'
import Story from '../src/board-story.js'
import Board from '../src/board.js'

const clock=at=>'time '+at
const incident=()=>({
  title:'A1 · 返回格式异常',project:'例行检查',task:'demo-task',from:'desk:main',to:'lab:main',
  automation:{origin:'desk',fault:'invalid',stage:'hold',failureAt:100},
  events:[
    {actor:'desk:main',kind:'ask',at:101,text:'自动巡检发现返回格式异常。'},
    {actor:'lab:main',kind:'claim',at:110,text:'建议先查日志。',receipt:'aaa'},
    {actor:'desk:main',kind:'note',at:120,text:'还需要核实来源。',receipt:'bbb'},
    {actor:'lab:main',kind:'note',at:130,text:'仍缺少恢复证据，已暂停。'},
    {actor:'human',kind:'note',at:150,text:'查一下。'}
  ]
})
const task=()=>({id:'demo-task',d:{id:'desk'},run:{source:'monitor',metrics:{lanes:[
  {code:'A1',events:[{state:'failed',reason:'unknown',finishedAt:new Date(100).toISOString()}]}
]}}})
test('历史误分类不能覆盖原始观测，系统和人的发言不能冒充助手',()=>{
  const t=incident(),copy=structuredClone(t)
  const obs=Story.observation(t,task(),'A1',clock)
  assert.equal(obs.title,'A1 · 调用失败')
  const summary=Story.brief(t,obs,false)
  assert.match(summary.body,/没有说明原因/)
  assert.match(summary.body,/lab:main 提了建议，desk:main 给了复核意见/)
  assert.match(summary.body,/还没有修复结果/)
  const rows=Story.turns(t,obs,false)
  assert.deepEqual(rows.map(e=>e.role),['owner','system','agent','agent','system'])
  assert.deepEqual(rows.map(e=>e.label),['仅记录，未派单','暂停排查','复核意见','排查建议','发现问题'])
  assert.equal(rows[3].text,'建议先查日志。')
  assert.doesNotMatch(rows.at(-1).text,/格式异常/)
  assert.deepEqual(t,copy)
  const draft=Story.draft(obs,t.events.at(-1).text)
  assert.match(draft,/只读排查/)
  assert.match(draft,/查一下/)
  assert.doesNotMatch(draft,/返回格式异常|建议先查日志|还需要核实来源/)
})
test('分路、时间、任务和设备必须都吻合才可以给出原因',()=>{
  const t=incident(),j=task(),events=j.run.metrics.lanes[0].events
  events[0].reason='timeout'
  const describe=()=>Story.observation(t,j,'A1',clock)
  assert.match(describe().title,/超时/)
  j.d.id='other'
  assert.equal(describe().unknown,true)
  j.d.id='desk'
  j.id='other'
  assert.equal(describe().unknown,true)
  j.id=t.task
  events[0].finishedAt=new Date(110).toISOString()
  assert.equal(describe().unknown,true)
  assert.equal(Story.observation(t,j,'A2',clock).unknown,true)
})
test('新一轮定时失败与用户留言按实际时间排列，不产生虚假回复',()=>{
  const t=incident(),j=task()
  t.automation.fault='schedule'
  t.title='示例 · 上次失败'
  j.job={title:'示例',result:'error',lastAt:new Date(140).toISOString()}
  const obs=Story.observation(t,j,null,clock)
  const rows=Story.turns(t,obs,false)
  assert.equal(obs.when,140)
  assert.equal(rows[0].at,150)
  assert.equal(rows[1].role,'system')
  assert.equal(rows[1].at,140)
  assert.match(Story.brief(t,obs,false).next,/日志/)
  assert.match(Story.brief(t,obs,false).body,/针对上一次失败/)
  const archived=structuredClone(t)
  archived.automation.stage='recovered'
  const old=Story.observation(archived,j,null,clock)
  assert.equal(old.when,100)
  assert.equal(Story.turns(archived,old,true).length,t.events.length)
  j.ambiguous=true
  assert.equal(Story.observation(t,j,null,clock).when,100)
})
test('补充的恢复时间作为系统证据，后续成功不归功于候选方案',()=>{
  const t=incident()
  t.automation.stage='tested'
  t.events.push({kind:'submit',actor:t.to,at:170,text:'模拟完成。',evidence:'模拟通过。'})
  t.automation.recoveredAt=190
  const obs=Story.observation(t,task(),'A1',clock),ok=Board.resolved(t)
  const rows=Story.turns(t,obs,ok)
  assert.equal(rows[0].role,'system')
  assert.equal(rows[0].at,190)
  assert.match(Story.brief(t,obs,ok).body,/没有部署/)
  t.automation.recoveredAt=170
  assert.equal(Story.turns(t,obs,true).length,t.events.length)
})
test('人工验收与补充留言不相互覆盖，未回帖的角色不称为已复核',()=>{
  const t=incident()
  t.events=t.events.filter(e=>!e.receipt||e.actor===t.to)
  assert.doesNotMatch(Story.brief(t,{},false).body,/复核意见/)
  delete t.automation
  t.events.push({kind:'submit',actor:t.to,text:'复测完成',at:200},
    {kind:'approve',actor:'human',text:'结果通过',at:250},
    {kind:'note',actor:'human',text:'附注',at:260})
  assert.equal(Story.brief(t,{},false).body,'结果通过')
  assert.equal(Story.turns(t,{},false)[0].text,'附注')
})

test('同一计划补查授权原因，旧回复不能覆盖新证据',()=>{
  const t=incident()
  Object.assign(t.automation,{fault:'schedule',assessment:{failureAt:200,fault:'authLocked'}})
  const j={id:t.task,d:{id:'desk'},job:{title:'sample',result:'error',lastAt:new Date(200).toISOString()}}
  const obs=Story.observation(t,j,'',clock)
  assert.equal(obs.when,200)
  assert.match(Story.brief(t,obs,false).body,/认证失败.*无权/)
  assert.equal(Board.stateName(t),'需核对授权')
  assert.equal(Board.attention(t),true)
  j.job.lastAt=new Date(300).toISOString()
  const newer=Story.brief(t,Story.observation(t,j,'',clock),false)
  assert.doesNotMatch(newer.body,/认证失败/)
  assert.match(newer.body,/没有新的排查记录/)
})

test('自动跟进与应用只读策略不等于业务恢复，撤销、超时和高风险恢复提醒',()=>{
  const t=incident(),p={enabled:true,repairEnabled:true,workers:[{id:'desk'}],last:200}
  const follow=()=>Board.following(t,p,250)
  for(const fault of ['auth','authLocked','delivery','invalid','unspecified','update','schedule']){
    t.automation.fault=fault
    assert.equal(follow(),'')
  }
  t.automation.fault='timeout'
  t.following=follow()
  assert.equal(t.following,'watch')
  assert.equal(Board.attention(t),false)
  assert.equal(Board.resolved(t),false)
  for(const stop of [{fault:true},{enabled:false},{repairEnabled:false},{workers:[]},{last:-999999}]){
    assert.equal(Board.following(t,{...p,...stop},250),'')
  }
  assert.equal(Board.following(t,{...p,last:90000000},90000000),'')
  t.automation.patch={baseMs:400}
  assert.equal(follow(),'')
  t.automation.stage='tested'
  t.automation.key='demo'
  t.events.push({actor:t.to,at:230,kind:'submit',text:'checked',evidence:'test'})
  assert.equal(follow(),'')
  p.workers[0].policyCase='demo'
  t.following=follow()
  assert.equal(t.following,'applied')
  assert.match(Story.brief(t,{what:'观测'},false).body,/采集重试间隔.*没有重跑/)
  assert.equal(Board.resolved(t),false)
  t.events.push({actor:'human',at:240,kind:'return',text:'more'})
  assert.equal(follow(),'')
  assert.ok(Board.attention(t))
})

test('监测源覆盖旧记录时明确区分当时的超时与新一轮就绪',()=>{
  const t=incident(),j=task()
  t.automation.fault='timeout'
  j.run.metrics.lanes[0].events=[{state:'ready',finishedAt:new Date(200).toISOString()}]
  const obs=Story.observation(t,j,'A1',clock)
  assert.match(obs.what,/当时.*超时.*最新.*已就绪/)
  assert.doesNotMatch(obs.what,/已恢复/)
  j.run.metrics.lanes[0].events=[{state:'failed',reason:'unknown',finishedAt:new Date(100).toISOString()}]
  assert.ok(Story.observation(t,j,'A1',clock).unknown)
})

test('已恢复的讨论继续追问，只有对应的真实回执能显示为答复',()=>{
  const t=incident()
  t.automation.stage='recovered'
  t.events.push({kind:'submit',actor:t.to,at:160,text:'已恢复',evidence:'两次复查一致'})
  const p={enabled:true,conversationEnabled:true,workers:[{id:'lab'}]}
  assert.equal(Board.canFollow(t,p),true)
  assert.equal(Board.canFollow(t,{...p,conversationEnabled:false}),false)
  assert.equal(Board.canFollow({...t,to:'lab:other'},p),false)
  t.followups=[{state:'queued',question:5,updatedAt:180}]
  assert.equal(Story.exchange(t).status,'queued')
  assert.ok(Board.resolved(t))
  assert.equal(Board.latestAt(t),180)
  Object.assign(t.followups[0],{state:'answered',reply:7,updatedAt:200})
  t.events.push({kind:'note',actor:t.to,at:200,text:'无法确定原因。'})
  assert.equal(Story.exchange(t).status,'invalid')
  t.events[6].receipt='proof'
  assert.equal(Story.exchange(t).reply.text,'无法确定原因。')
  const rows=Story.turns(t,{},true)
  assert.equal(rows[0].label,'回复我的追问')
  assert.equal(rows[0].replyTo,t.events[4].text)
  assert.equal(rows.filter(r=>r.pinned).length,2)
  assert.equal(Board.phase(t),'submit')
  assert.equal(Board.attention(t),false)
})

test('无当前监测时仍能展示故障现场，未留证的旧帖不虚构步骤',()=>{
  const t=incident()
  assert.equal(Story.observation(t,null,'A1',clock).unknown,true)
  t.automation.failure={durationMs:2000,attempts:1,reason:'timeout',attemptDetails:[
    {step:'connect',elapsedMs:1600,httpStatus:504,reason:'timeout'}]}
  const obs=Story.observation(t,null,'A1',clock)
  assert.match(obs.title,/超时/)
  const trace=Story.evidence(obs.snapshot)
  assert.match(trace.steps[0],/连接服务.*504/)
  assert.match(trace.summary,/2 秒/)
  assert.match(Story.evidence({durationMs:25,attempts:2}).summary,/步骤未记录/)
  assert.equal(Story.review(t,id=>id),'')
  t.automation.review='objection'
  assert.match(Story.review(t,id=>id),/lab:main.*desk:main.*有保留/)
  delete t.events[2].receipt
  assert.equal(Story.review(t,id=>id),'')
})
test('撤回排队问题后，较晚返回的回答应排在最上面，原帖状态独立',()=>{
  const t=incident(),p={enabled:true,conversationEnabled:true,workers:[{id:'lab'}],pausedProjects:[t.project]}
  assert.equal(Board.canFollow(t,p),false)
  t.events.push({actor:'human',text:'第二条',kind:'note',at:200})
  t.followups=[{question:5,state:'working',updatedAt:160},{question:6,state:'withdrawn',updatedAt:210}]
  assert.match(Board.threadStatus(t).chat,/撤回.*1 条处理中/)
  t.events.push({actor:t.to,kind:'note',at:230,text:'这是第一条答复',receipt:'abc'})
  Object.assign(t.followups[0],{state:'answered',reply:7,updatedAt:230})
  assert.equal(Board.latestAt(t),230)
  assert.equal(Story.exchange(t).reply.text,'这是第一条答复')
  assert.equal(Story.turns(t,{},false).find(r=>r.text==='第二条').label,'已撤回')
  assert.equal(Board.threadStatus(t).need,true)
  assert.match(Board.threadStatus(t).chat,/已回复/)
})
