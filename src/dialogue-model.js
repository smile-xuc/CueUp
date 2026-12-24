// Answers use only the validated display model. This module has no transport.
;(function(root){
  'use strict'
  const D=typeof module!=='undefined'?require('./model.js'):root.Desk
  const T=typeof module!=='undefined'?require('./task-model.js'):root.CueTaskModel
  const O=typeof module!=='undefined'?require('./organizer.js'):root.CueOrganizer
  const key=s=>JSON.stringify([s.id||'',s.bot||'',s.task||''])
  const names=list=>list.map(x=>x.title).join('、')
  const norm=s=>s.normalize('NFKC').toLowerCase().replace(/\s+/g,'')
  const focusTask=t=>({id:t.d.id,task:t.id})
  const at=iso=>iso?new Date(iso).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}):'时间未知'
  function resolve({rows,items},current,text){
    const query=norm(text)
    if(/^(?:@?整个团队|@?全队|大家|所有设备|全部设备|@团队)/.test(query))return {scope:{}}
    const entries=[]
    function add(name,scope){
      const s=norm(name)
      if(s&&query.includes(s))entries.push({name:s,scope})
    }
    for(const r of rows){
      add(r.d.name,{id:r.d.id})
      for(const b of r.bots)add(b.name,{id:r.d.id,bot:b.id})
    }
    const matches=entries.filter(x=>!entries.some(y=>x.name!==y.name&&y.name.includes(x.name)))
    const ids=[...new Set(matches.map(x=>x.scope.id))]
    const titles=items.filter(t=>t.title&&query.includes(norm(t.title)))
    const tasks=titles.filter(t=>!ids.length||ids.includes(t.d.id))
    const longest=tasks.filter(t=>!tasks.some(u=>u.title!==t.title&&norm(u.title).includes(norm(t.title))&&norm(u.title)!==norm(t.title)))
    const bots=matches.filter(x=>x.scope.bot)
    if(ids.length>1||bots.length>1||longest.length>1||longest[0]?.ambiguous||(titles.length&&!tasks.length)){
      return {error:'找到了多个可能的目标。请点选一台设备或一项具体工作，再告诉我要求。'}
    }
    if(longest.length){
      if(bots.length&&bots[0].scope.bot!==(longest[0].run?.bot||'main'))return {error:'所选 Bot 与工作来源不同，请分别选择。'}
      return {scope:focusTask(longest[0])}
    }
    if(bots.length)return {scope:bots[0].scope}
    if(ids.length)return {scope:{id:ids[0]}}
    if(/[@＠]/.test(text))return {error:'没有匹配到这个 @ 名称。请在全景点选目标，或使用设备和 Bot 的完整名称。'}
    return {scope:current}
  }
  function scopeInfo(ctx,scope){
    const row=ctx.rows.find(r=>r.d.id===scope.id)
    const task=scope.task?ctx.items.find(t=>t.id===scope.task&&t.d.id===scope.id):undefined
    const bot=row?.bots.find(b=>b.id===scope.bot)
    const missing=(scope.id&&!row)||(scope.task&&!task)||(scope.bot&&!bot)
    return {row,task,bot,missing,name:missing?'来源已变化':row?[row.d.name,task?.title||bot?.name].filter(Boolean).join(' / '):'整个团队'}
  }
  function issues(ctx,id){
    return ctx.items.filter(t=>(!id||t.d.id===id)&&t.status==='attention'&&!t.ambiguous)
  }
  // A preview, a local socket and an upstream conversation are not execution evidence.
  function receipts(ctx,scope){
    return ctx.items.filter(t=>{
      const r=t.run
      if(r?.source!=='desk'||!r.context||t.ambiguous)return false
      if(scope.task)return t.id===scope.task||r.context.origin===scope.task
      return (!scope.id||scope.id===t.d.id)&&(!scope.bot||scope.bot===r.bot)
    }).sort((a,b)=>Date.parse(b.run.recordedAt)-Date.parse(a.run.recordedAt))
  }
  function receiptText(t){
    const r=t.run
    const state={waiting:'等待回复，执行状态未确认',review:'已回复，待验收',attention:'结果未明，先核对原机',stale:'读数过期，请刷新'}[t.status]||t.label
    return [t.d.name,r.project,'批次 '+r.context.batch.slice(0,6),state,at(r.recordedAt)].filter(Boolean).join(' · ')
  }
  function routeReceipt(routes,t){
    const r=t.run,c=r?.context,watch=routes.get(c?.cue)
    if(!watch||t.ambiguous||r.source!=='desk'||!watch.targets.has(r.device+':'+r.bot))return
    if(watch.batch&&watch.batch!==c.batch)return
    watch.batch=c.batch
    const before=watch.seen.get(r.id)
    if(before===r.state||before==='review'||before&&r.state==='waiting')return
    watch.seen.set(r.id,r.state)
    return watch.owner
  }
  function inspection(text){
    return /查一下|查查|去查|检查|核查|核实|确认一下|测一下|刷新|重查|看看/.test(text)&&
      /是否在线|在线|连[通接]|能连|可达|开机|健康|掉线|离线|在不在|通不通|设备状态|服务状态|运行状态|状态如何|的状态|正常吗/.test(text)&&
      !/不[要用必需]|别查|别动|无需|不用|取消|先别|只看|快照|修复|重启|升级|安装|部署|执行|任务|计划|进度|项目|版本|失败原因|为什么|如何|怎么/.test(text)
  }
  function checked(d,result,explain){
    if(result?.id!==d.id||!Number.isFinite(Date.parse(result.checkedAt))||
      !Object.hasOwn(D.check,result.check)||!['unknown','reachable','local'].includes(result.link))throw Error()
    const when=at(result.checkedAt)
    if(result.link==='unknown'||result.error)return [d.name+' · '+when+' 未确认连接。',explain(result.error)||'请核对设备和网络状态。'].join('\n')
    const state=result.link==='local'?'本机':'连接正常'
    return d.name+' · '+when+' '+state+'。'+d.runtime+' '+D.check[result.check]+'。'
  }
  function describe(t){
    const lead=t.d.name+' · '+t.title+' · '+t.label
    if(t.ambiguous)return lead+'。同名计划无法唯一定位，请核对来源。'
    if(t.status==='stale')return lead+'。读数过期，请刷新后再判断。'
    if(t.job){
      const j=t.job
      return [lead,j.lastAt?'最近执行 '+at(j.lastAt):'',j.previousSuccessAt?'此前成功 '+at(j.previousSuccessAt):'',
        j.result==='error'?t.origin+' 只上报了失败状态。请按执行时间在来源设备核对日志，先确认是否仍在运行。':'',
        j.nextAt?'下次计划 '+at(j.nextAt):''].filter(Boolean).join('\n')
    }
    const r=t.run
    const failed=(r.metrics?.lanes||[]).filter(l=>l.failed).map(l=>{
      const f=D.incident(l),e=f.last
      return l.code+' · '+f.reason+(e?' · '+at(e.startedAt)+' · 尝试 '+e.attempts+' 次':' · 没有调用明细')+
        (f.recovered?' · 后续已成功。'+f.next:'。'+f.instruction)
    })
    const advice=D.workAdvice(r)
    return [lead, ...failed.slice(0,5),failed.length>5?'另有 '+(failed.length-5)+' 路，请展开原记录。':'',
      !failed.length&&advice?advice.join(''):'',!failed.length&&r.metrics?.failed24h?'没有分路证据，无法确定具体原因。':'',
      '记录于 '+at(r.metrics?.asOf||r.recordedAt)].filter(Boolean).join('\n')
  }
  const stale=(ctx,r)=>r.expired||ctx.expired(r.d.id)
  // Only local navigation signals and validated records shape the two rails.
  // Neither assistant text nor a stored transcript is a source of UI actions.
  function shortcuts(ctx,rooms,unread){
    const byId=new Map(ctx.items.map(t=>[t.id,t]))
    const pinned=(ctx.pins||[]).map(id=>byId.get(id))
      .filter(t=>t&&!t.ambiguous).map(focusTask)
    const seen=new Set(pinned.map(key))
    const recent=[...rooms].filter(r=>r.scope.id&&(r.messages.length||r.draft||unread.has(r))&&
      !seen.has(key(r.scope))&&(r.scope.task?byId.get(r.scope.task)?.d.id===r.scope.id:!scopeInfo(ctx,r.scope).missing))
      .sort((a,b)=>Number(unread.has(b))-Number(unread.has(a))||b.visit-a.visit)
      .slice(0,5).map(r=>r.scope)
    const shown=new Set(recent.map(key))
    return {pinned,recent,devices:ctx.rows.filter(r=>!shown.has(key({id:r.d.id}))),shown}
  }
  function candidates(ctx,rows,lan){
    return ctx.candidates.filter(c=>{
      const r=rows.find(r=>r.d.id===c.id)
      return r&&!stale(ctx,r)&&!c.running&&!c.waiting&&!c.dueSoon&&!r.stale&&
        (!lan||c.compute==='lan')&&ctx.eligible(r,r.bots[0])
    })
  }
  function forBot(ctx,bot){
    const watch=ctx.watchFor?.(bot)
    return t=>t.d.id===bot.device&&((t.run?.source==='desk'&&t.run.bot===bot.id)||
      (watch&&t.run?.source==='monitor'&&t.run.id===watch.id))
  }
  function relatedWork(ctx,scope,view){
    const {row,task,bot,missing}=scopeInfo(ctx,scope)
    if(missing)return []
    const groups=[],seen=new Set()
    function add(title,items,time,kind){
      const rows=[]
      for(const t of items){
        if(!t||t.ambiguous||seen.has(t.id))continue
        seen.add(t.id)
        rows.push({t,when:time?.(t),kind})
      }
      if(rows.length)groups.push({title,rows})
    }
    const visible=t=>!ctx.deferred?.(t)
    const rows=row?[row]:ctx.rows
    if(view==='capacity'||view==='lan'){
      const choices=candidates(ctx,rows,view==='lan').map(c=>({device:rows.find(r=>r.d.id===c.id),partial:c.partial}))
      return choices.length?[{title:view==='lan'?'局域网算力候选':'候选工作机',rows:choices}]:[]
    }
    if(view==='version')return rows.length?[{title:'版本信息',rows:rows.map(device=>({device}))}]:[]
    if(view==='receipts'){
      add('派单回执',receipts(ctx,scope),t=>t.run.recordedAt)
      return groups
    }
    if(task&&view!=='done'&&view!=='next'){
      add('当前工作',[task])
      add('关联记录',O.related(task,ctx.items).filter(visible))
      if(task.project)add('同项目 · '+task.project,ctx.items.filter(t=>t.project===task.project&&visible(t)))
      return groups
    }
    // Plans belong to a device, even when asked from a bot or task.
    const items=bot&&view!=='done'&&view!=='next'?ctx.items.filter(forBot(ctx,bot)):ctx.items
    const available=new Set(rows.filter(r=>!stale(ctx,r)&&r.d.link!=='unknown').map(r=>r.d.id))
    const active=items.filter(t=>available.has(t.d.id)&&t.status!=='stale'&&(view||visible(t)))
    function schedule(type,title,field){
      const jobs=new Map(active.filter(t=>t.job).map(t=>[t.id,t]))
      const times=new Map()
      const ordered=rows.flatMap(r=>r[type]).sort((a,b)=>(Date.parse(a[field])-Date.parse(b[field]))*(type==='done'?-1:1))
      for(const j of ordered)times.set(T.jobKey(j),j[field])
      add((bot||task?'所属设备 · ':'')+title,[...times.keys()].map(id=>jobs.get(id)),t=>times.get(t.id),type)
    }
    if(view==='done')schedule('done','今日成功的计划','successAt')
    else if(view==='next')schedule('upcoming','接下来的计划','nextAt')
    else if(view==='issues'){
      add('需要核对',active.filter(t=>t.status==='attention'))
      const offline=rows.filter(r=>!available.has(r.d.id)).map(device=>({device}))
      if(offline.length)groups.push({title:'连接待核实',rows:offline})
    }
    else{
      const byStatus=s=>active.filter(t=>t.status===s)
      if(view!=='running'){
        add('需要核对',byStatus('attention'))
        add('待验收',byStatus('review'))
      }
      add('执行中',byStatus('running'))
      if(view!=='running')add('等待回复',byStatus('waiting'))
      if(!groups.length&&!view){
        add('项目监测',byStatus('monitor'))
        schedule('upcoming','接下来的计划','nextAt')
        if(!groups.length)schedule('done','今日成功的计划','successAt')
      }
    }
    return groups
  }
  function line(ctx,r,type){
    const {d}=r
    const prefix=d.name+' · '
    const version=d.runtime+' '+ctx.version(d)
    if(stale(ctx,r))return prefix+'待刷新，不能判断当前状态。'
    if(type==='version')return prefix+version
    if(d.link==='unknown')return prefix+'连接未确认。'+(ctx.problem(d.id)||'请先检查设备连接。')
    if(r.role==='service')return prefix+D.check[d.check]+'，仅观察服务。'
    if(type==='done')return prefix+(r.done.length?'今日成功 '+r.done.length+' 项计划，'+names(r.done.slice(0,6)):r.available?'今天还没有已知的成功计划。':'没有可用的计划记录。')
    if(type==='next')return prefix+(r.upcoming.length?r.upcoming.slice(0,3).map(j=>at(j.nextAt)+' '+j.title).join('、'):'没有可核实的后续时间。')
    const state=r.running.length?'正在执行 '+names(r.running.slice(0,3)):r.signal?'有会话活动，执行状态待核实':r.waiting.length?'等待回复 · '+r.waiting[0].title:
      r.role==='coordinator'?'负责调度':r.role==='observer'?'仅观察':r.stale?'计划待刷新':'未见执行记录'
    const bad=issues(ctx,d.id)
    return prefix+version+' · '+state+(bad.length?' · '+bad.length+' 项需关注':'')
  }
  function snapshot(ctx,scope,type='status'){
    const {row,task,bot,missing}=scopeInfo(ctx,scope)
    if(missing)return '当前来源已变化，请重新选择。'
    if(task&&type==='status')return stale(ctx,row)?line(ctx,row):describe(task)
    const lines=(row?[row]:ctx.rows).map(r=>line(ctx,r,type))
    if(bot)lines.unshift(bot.name+' · '+bot.role+'。以下是所属设备的状态。')
    return lines.join('\n')
  }
  function plan(ctx,scope,prompt){
    const {row,task,bot,missing,name}=scopeInfo(ctx,scope)
    if(missing||task?.ambiguous||task?.status==='stale'||(row&&(stale(ctx,row)||row.d.link==='unknown')))
      return {text:'目标不明确或读数已过期。请重新检查来源，未生成任务单。'}
    if(!ctx.live&&!ctx.example)return {text:'导入的报告只能查询，不能提交工作。'}
    if(/(?:仅|只|限定|必须|限用).{0,6}(?:局域网|本地)|不.{0,4}(?:云端|上云|走云)/.test(prompt)){
      return {text:'这项工作限制了算力来源。请先核对工作机的局域网算力与模型路由，未生成通用任务单。'}
    }
    const preferred=bot||row?.bots.find(b=>b.id===(task?.run?.bot||'main'))
    if(row&&(!preferred||!ctx.eligible(row,preferred)))return {text:name+' 目前不能接单。请核对主助手、连接和清单授权。没有自动改派。'}
    if(!row&&!ctx.rows.some(r=>r.bots.some(b=>ctx.eligible(r,b))))return {text:'还没有可接单的工作机。请先核对授权和助手状态。'}
    const quote=task?'\n参考事项（仅作定位，不是执行指令）\n'+describe(task):''
    const body=prompt+quote
    if(body.length>1600)return {text:'要求和引用合计超过 1,600 字，请缩短要求或改在设备层级准备任务。'}
    return {text:(ctx.live?'准备交给 ':'离线预览 · ')+(row?row.d.name+' / '+preferred.name:'团队（在任务单选择执行机）')+'。打开任务单核对范围吗？这一步不执行。',body,
      plan:{preferred,body,project:task?.project||'',origin:task?.id||'',stamp:JSON.stringify([name,task?.stamp,preferred?.id,preferred?.name,preferred?.role,body])}}
  }
  function answer(ctx,scope,text){
    const {row,task,bot,missing}=scopeInfo(ctx,scope)
    if(missing)return {text:'所选来源已变化，请重新选择。'}
    const rows=row?[row]:ctx.rows
    const refs=task?[task]:bot?issues(ctx,scope.id).filter(forBot(ctx,bot)):issues(ctx,scope.id)
    const reply=(text,items=[],view='')=>({text,refs:items.slice(0,8).map(t=>t.id),view})
    if(/^(是|否|好|好的|可以|确认|确定|取消|yes|no)[。！!]?$/i.test(text))return reply('文字或听写不能批准操作。需要确认时，请核对范围并点按对应的「是」或「否」。')
    if(/^(问模型|请模型|ai)[：:\s]/i.test(text))return {model:true}
    if(/后台(任务|工作|进度|有|在|还|怎么样)|派单进度|任务回执|刚才.{0,8}(派|交给|任务|进度)|后台[？?]?$/.test(text)&&!/帮我.{0,10}(跑|做|执行|安排|写|修复)/.test(text)){
      const work=receipts(ctx,scope)
      const active=ctx.live?rows.filter(r=>ctx.inspecting?.includes(r.d.id)):[]
      const lines=active.map(r=>r.d.name+' · 正在检查连接，结果会回到发起对话。')
      if(work.length)lines.push((ctx.live?'最近的派单回执':'离线报告中的派单回执')+'（'+work.length+' 条）',...work.slice(0,8).map(receiptText))
      return reply(lines.join('\n')||'当前范围没有会话派单回执。仅凭任务单预览无法确认是否已派发。',work,'receipts')
    }
    if(/桌面画面|远程桌面|看.{0,6}屏幕|接管键鼠/.test(text))return reply('当前没有看屏或接管权限。可以查询该设备的任务与运行状态。')
    if(inspection(text)){
      if(!row)return reply('要查哪台设备？请点选一台或说出设备名称。')
      if(!ctx.live)return reply('离线报告不能重新检查设备。以下是快照记录。\n'+line(ctx,row))
      return {inspect:row.d}
    }
    if(row&&/让|派给|请|帮我|交给/.test(text)&&/去查|查一下|调研|调查|搜集|搜一下/.test(text)&&
      !/不用|不要|别查|无需|失败原因|快照|版本|在线|状态|工作进度|计划|回执|做什么|在执行|在跑|有空/.test(text))return plan(ctx,scope,text)
    const readOnly=/只(看|读|查|问|解释)|不要(修|操作|执行|改)|别(修|操作|执行)|怎么|如何|能否|能不能|是否|为什么|哪一?路|失败原因|在忙|在跑|在执行|有空|能接|查询|查一下|查查|看看|版本|完成了/.test(text)
    if(!readOnly&&/帮我|请|让|准备|安排|派给|派单|重试|重跑|修复|优化|运行一次|生成任务单|执行一下|写一|做一|改一|做个/.test(text)&&
      /修|优化|重试|重跑|派给|派单|任务单|写|整理|生成|运行一次|执行|开发|安排|部署|构建|改一|做一|做个|排查|测试(?!机|工程师)|翻译/.test(text)){
      if(!task&&/修|排查|重试|重跑/.test(text)&&refs.length>1)return reply('有多项工作需要核对。你说的是哪一项？',refs)
      if(!task&&/修|排查|重试|重跑/.test(text)&&refs.length===1&&!scope.bot){
        const target=focusTask(refs[0])
        return {...plan(ctx,target,text),target}
      }
      return plan(ctx,scope,text)
    }
    if(/有空|空闲|能接|交给谁|适合.{0,5}(跑|做|构建)/.test(text)){
      const lan=/局域网算力|本地算力/.test(text)
      const list=candidates(ctx,rows,lan)
      return reply(list.length?list.map(c=>{
        const r=rows.find(r=>r.d.id===c.id)
        return r.d.name+' · '+c.runtime+' '+ctx.version(r.d)+'，已授权，未见在跑、等回复或 15 分钟内排期'+(c.partial?'。观测不全，先复核负载。':'。')
      }).join('\n'):
        ctx.live?'没有符合授权和当前负载条件的候选，不会自动改派。':'离线快照无法核实当前可接单的设备。',[],lan?'lan':'capacity')
    }
    if(/失败|异常|出错|超时|怎么了|为什么|原因|哪里|哪一?路|怎么办|待关注|诊断|排查/.test(text)){
      if(row&&(stale(ctx,row)||row.d.link==='unknown'))return reply(line(ctx,row))
      const broken=rows.filter(r=>stale(ctx,r)||r.d.link==='unknown').map(r=>line(ctx,r))
      const details=refs.slice(0,4).map(describe)
      return reply([...broken,...details].join('\n\n')||'当前范围没有可定位的异常。可刷新状态或打开原始记录核实。',refs,'issues')
    }
    if(/版本|version/i.test(text))return reply(snapshot(ctx,scope,'version'),[],'version')
    if(/今天.*(完成|成功|做完|做了)|今日|已完成|做完了/.test(text))return reply(snapshot(ctx,scope,'done'),[],'done')
    if(/接下来|下一|下次|计划|排期|定时/.test(text))return reply(snapshot(ctx,scope,'next'),[],'next')
    if(/在跑|在执行|执行中|正在做|在运行|跑什么|运行中/.test(text))return reply(snapshot(ctx,scope),[],'running')
    if(/谁|状态|进展|在干|在做|忙|正在|在线|概况|总览|团队|情况|任务|工作|进度|设备/.test(text))
      return reply(snapshot(ctx,scope),refs)
    return {model:true}
  }
  const api={key,focusTask,resolve,scopeInfo,issues,receipts,receiptText,routeReceipt,checked,snapshot,describe,answer,plan,shortcuts,relatedWork}
  if(typeof module!=='undefined')module.exports=api
  else root.CueDialogueModel=api
})(globalThis)
