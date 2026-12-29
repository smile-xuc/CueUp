(function (root) {
  'use strict'
  const state = Object.freeze({ running: '执行中', waiting: '待处理', review: '待验收', accepted: '已验收', unknown: '待核实',
    recovered:'后续已成功', current: '已更新', delayed: '有延迟', errors: '有失败', stale: '已过期' })
  const source = Object.freeze({ desk: '工作台', telegram: 'Telegram', local: '本机', app: '手机 App', monitor: '项目监测' })
  const check = Object.freeze({ process: '进程存在', listener: '端口监听', cli: '命令可用', ha_web: '网页可达', unknown: '未核实' })
  const channels = Object.freeze({telegram:'Telegram', cron:'定时任务', terminal:'终端', api:'API', other:'其他入口'})
  const signals = Object.freeze({closed:'会话已结束',running:'报告运行中',done:'报告已完成',failed:'报告失败',aborted:'报告中断',unknown:'进度未知'})
  const stamp=s=>typeof s==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(s) && Number.isFinite(Date.parse(s))
  const brand=value=>typeof value==='string'?value.replace(/\bcrewup\b/gi,'CueUp')
    .replace(/一个人，也有一支团队。|一声令下，整个团队协同。/g,'有想法？让团队一起上')
    .replaceAll('One cue. Your whole crew.','Got an idea? Cue your crew.'):value
  // Normalize display labels in older snapshots without rewriting stored identifiers or journal entries.
  function display(data){
    validate(data)
    return {...data,devices:data.devices.map(d=>({...d,name:brand(d.name),runtime:brand(d.runtime),
      ...(d.schedules && {schedules:d.schedules.map(g=>({...g,jobs:g.jobs?.map(j=>({...j,title:brand(j.title)}))??null}))})})),
      runs:data.runs.map(r=>({...r,project:brand(r.project),title:brand(r.title),evidence:brand(r.evidence)}))}
  }
  const scheduleNames=Object.freeze({codex:'Codex',hermes:'Hermes',openclaw:'OpenClaw',launchd:'macOS 定时服务'})
  function safeTitle(s){
    return typeof s==='string' && !!s.trim() && s.length<=96 &&
      !/[<>@\\\u0000-\u001f\u202a-\u202e\u2066-\u2069]|:\/\/|sk-|gh[pousr]_|github_pat_|api[_ -]?key|bearer |password|token|\/Users\/|\/home\/|[A-Za-z0-9_-]{32}|\d{8}|(?:\d+\.){3}\d+/i.test(s)
  }
  function validateSchedules(groups){
    expect(Array.isArray(groups) && groups.length<=4,'定时来源无效')
    const seen=new Set()
    for(const g of groups){
      fields(g,['source','asOf','stale','jobs'])
      expect(typeof g.source==='string' && Object.hasOwn(scheduleNames,g.source) && !seen.has(g.source) &&
        stamp(g.asOf) && typeof g.stale==='boolean','定时来源重复或无效')
      seen.add(g.source)
      if(g.jobs===null && g.stale)continue
      expect(Array.isArray(g.jobs) && g.jobs.length<=300,'任务列表无效')
      for(const job of g.jobs){
        fields(job,['title','mode','rate','result','lastAt','nextAt','previousSuccessAt','needs'])
        expect((job.needs===undefined || (Array.isArray(job.needs) && job.needs.length<=5 && job.needs.every(n=>typeof n==='string' && Object.hasOwn(dependencies,n)))) && safeTitle(job.title) && ['enabled','paused','complete','unknown'].includes(job.mode) &&
          ['ok','error','unknown','running','skipped'].includes(job.result) &&
          typeof job.rate==='string' && /^(once|custom|every [1-9]\d{0,8}|cron [0-9*\/?, -]{9,64})$/.test(job.rate) &&
          (job.previousSuccessAt===undefined || (job.result!=='ok' && stamp(job.previousSuccessAt) && Date.parse(job.previousSuccessAt)<=Date.parse(g.asOf))) &&
          (job.lastAt===null || stamp(job.lastAt)) && (job.nextAt===null || (stamp(job.nextAt) && job.mode==='enabled')),'定时记录无效')
      }
    }
  }
  function scheduleRows(db,now=Date.now()){
    return db.devices.flatMap(d=>(d.schedules??[]).flatMap(g=>(g.jobs??[]).map(job=>({
      ...job,device:d.id,deviceName:d.name,source:g.source,asOf:g.asOf,
      stale:g.stale || now-Date.parse(g.asOf)>300000
    }))))
  }
  function scheduleSummary(db,now=Date.now()){
    const groups=db.devices.flatMap(d=>d.schedules??[])
    const rows=scheduleRows(db,now).filter(r=>!r.stale)
    const active=rows.filter(r=>r.mode==='enabled')
    return {sources:groups.length,missing:groups.filter(g=>g.stale || now-Date.parse(g.asOf)>300000).length,
      total:rows.length,enabled:active.length,errors:active.filter(r=>r.result==='error').length,
      paused:rows.filter(r=>r.mode==='paused').length,complete:rows.filter(r=>r.mode==='complete').length,
      running:active.filter(r=>r.result==='running').length}
  }
  function monitorState(m){
    if (m===null) return 'unknown'
    fields(m,['asOf','fresh','total','windowMinutes','lastInputAt','lastFinishedAt','calls24h','failed24h','buckets','lanes'])
    const counter=x=>Number.isSafeInteger(x) && x>=0 && x<1e9
    expect(stamp(m.asOf) && [m.total,m.fresh,m.windowMinutes,m.calls24h,m.failed24h].every(counter) &&
      m.total>0 && m.fresh<=m.total && m.failed24h<=m.calls24h && m.windowMinutes>0 && m.windowMinutes<=10080 &&
      [m.lastInputAt,m.lastFinishedAt].every(v=>v===null || (stamp(v) && Date.parse(v)<=Date.parse(m.asOf)+30000)) &&
      (!m.fresh || (m.lastInputAt && Date.parse(m.asOf)-Date.parse(m.lastInputAt)<=m.windowMinutes*60000)),
      '项目指标无效')
    if(m.buckets!==undefined){
      expect(Array.isArray(m.buckets) && m.buckets.length===6,'项目需提供 6 个时段')
      let calls=0,failed=0
      for(const bucket of m.buckets){
        fields(bucket,['calls','failed'])
        expect(counter(bucket.calls) && counter(bucket.failed) && bucket.failed<=bucket.calls,'项目时段无效')
        calls+=bucket.calls
        failed+=bucket.failed
      }
      expect(calls===m.calls24h && failed===m.failed24h,'项目时段与合计不符')
    }
    const recovered=validateLanes(m)
    return m.fresh<m.total ? 'delayed' : recovered?'recovered':m.failed24h?'errors':'current'
  }
  function validateActivity(a){
    fields(a,['groups','asOf','limited','stale','timeline'])
    expect(Array.isArray(a.groups) && a.groups.length<=5 && stamp(a.asOf) &&
      typeof a.limited==='boolean' && typeof a.stale==='boolean','活动快照无效')
    const seen=new Set()
    expect(a.timeline===undefined || (Array.isArray(a.timeline) && a.timeline.length<=64),'活动时间线无效')
    for(const g of a.groups){
      fields(g,['channel','count','lastAt','signal'])
      expect(typeof g.channel==='string' && Object.hasOwn(channels,g.channel) && !seen.has(g.channel) &&
        Number.isSafeInteger(g.count) && g.count>0 && g.count<1e9 && stamp(g.lastAt) &&
        typeof g.signal==='string' && Object.hasOwn(signals,g.signal),'活动记录无效')
      seen.add(g.channel)
    }
    if(a.timeline){
      for(const g of a.timeline){
        fields(g,['channel','count','lastAt','signal'])
        expect(seen.has(g.channel) && Number.isSafeInteger(g.count) && g.count>0 && stamp(g.lastAt) &&
          typeof g.signal==='string' && Object.hasOwn(signals,g.signal),'会话更新无效')
      }
      for(const g of a.groups)expect(a.timeline.filter(t=>t.channel===g.channel).reduce((n,t)=>n+t.count,0)<=g.count,'会话数不一致')
    }
  }
  function activityRows(db, channel='') {
    return db.devices.flatMap(d=>(d.activity?.groups??[])
      .filter(g=>!channel || g.channel===channel)
      .map(g=>({...g,device:d, id:d.id+':'+g.channel})))
      .sort((a,b)=>Number(a.device.activity.stale)-Number(b.device.activity.stale) ||
        Date.parse(b.lastAt)-Date.parse(a.lastAt) || a.id.localeCompare(b.id))
  }
  function expect(ok, message) {
    if (!ok) throw new Error(message)
  }
  function fields(item, allowed) {
    expect(item && typeof item === 'object' && !Array.isArray(item) &&
      Object.keys(item).every(k => allowed.includes(k)), '快照中包含不支持的字段')
  }
  function label(s, max = 60) {
    expect(typeof s === 'string' && s.trim() && s.length <= max &&
      !/[\u0000-\u001f<>\u202a-\u202e\u2066-\u2069]/u.test(s), '文本字段不合法')
  }
  function id(s, seen) {
    expect(typeof s === 'string' && /^[a-z0-9_-]{1,36}$/.test(s) && !seen.has(s), '标识无效或重复')
    seen.add(s)
  }
  const engines=Object.freeze({native:'主 Agent',codex:'Codex CLI',claude:'Claude Code CLI',hermes:'Hermes',openclaw:'OpenClaw'})
  const botKey=s=>typeof s==='string' && /^[a-z][a-z0-9_-]{0,23}$/.test(s) && safeTitle(s)
  const botText=s=>safeTitle(s) && s.length<=24
  function validateBot(b,privateList=false){
    fields(b,['id','name','role','engine','avatar'])
    expect(botKey(b.id) && (!privateList||!b.id.startsWith('cu-')) &&
      botText(b.name) && botText(b.role) && Number.isInteger(b.avatar) && b.avatar>=0 && b.avatar<8 &&
      typeof b.engine==='string' && Object.hasOwn(engines,b.engine) && (b.id!=='main'||b.engine==='native'),'Bot 名称、分工或后端无效')
    return b
  }
  function botsFor(row,index,local=[]){
    if(['coordinator','service'].includes(row.role))return []
    const {d}=row
    const primary={id:'main',name:d.runtime+' Bot',engine:'native',role:'设备助手',avatar:index%8}
    const items=new Map([['main',primary]])
    for(const b of d.bots??[])items.set(b.id,b)
    for(const b of local){
      if(b.id==='main'||/^cu-[a-f0-9]{16}$/.test(b.id))items.set(b.id,validateBot(b))
    }
    return [...items.values()].map(b=>({...b,device:d.id,backend:b.engine==='native'?d.runtime:engines[b.engine],
      configured:(d.bots??[]).some(t=>t.id===b.id),local:local.some(t=>t.id===b.id)}))
  }
  // Identity is scoped to a device. Never fan out a device signal across roles.
  function botRuns(db,b){
    return db.runs.filter(r=>r.device===b.device && r.source==='desk' && r.bot===b.id)
  }
  // Prefer an exact title even if many entries match their device or project.
  // Preserve the source order within each rank for keyboard navigation.
  function quickMatches(entries,query){
    const text=query.toLowerCase().trim()
    if(!text)return entries.slice(0,60)
    const parts=text.split(/\s+/)
    const exact=[],titles=[],context=[]
    for(const entry of entries){
      if(!parts.every(s=>entry.search.includes(s)))continue
      const name=entry.title.toLowerCase()
      if(name===text)exact.push(entry)
      else if(parts.every(s=>name.includes(s)))titles.push(entry)
      else context.push(entry)
    }
    return [...exact,...titles,...context].slice(0,60)
  }
  function canPrepare(row,b,candidates){
    return !!row && b.device===row.d.id && row.role==='worker' && b.engine==='native' && !row.expired &&
      row.d.link==='reachable' && candidates.some(c=>c.id===b.device && c.runtime===row.d.runtime)
  }
  function handoff({targets,project,task,origin,thread,resource,actionId,cue}){
    expect(cue===undefined||typeof cue==='string'&&/^[a-f0-9]{32}$/.test(cue),'对话关联无效')
    const protection=resource?' --resource '+resource+' --action '+actionId:''
    const background=protection+(cue?' --cue '+cue:'')+' --detach'
    if(resource)expect(targets.length===1&&/^(?:device|desktop|build|vm|write-[a-z0-9_-]{1,24})$/.test(resource)&&/^[a-f0-9]{32}$/.test(actionId),'独占任务每次只能选择一个已授权目标')
    expect(targets.length<=8&&new Set(targets.map(({d,b})=>d.id+':'+b.id)).size===targets.length,'请选择至多 8 个不同的 Bot')
    expect(!origin||/^[a-f0-9]{16}$/.test(origin),'无效任务')
    if(thread)expect(['branch','resume'].includes(thread.kind)&&/^[0-9a-f]{32}$/.test(thread.receipt)&&targets.length===1&&
      targets[0].d.id===thread.device&&targets[0].b.id===thread.bot,'接续或旁支只能交给原设备上的原 Bot')
    expect(targets.length>0 && task.trim().length>0 && task.length<=1600,'请选择 Bot 并填写任务')
    expect(!project || (botText(project) && /^[\p{L}\p{N}][\p{L}\p{N} _.-]*$/u.test(project)),'项目名限 24 字，使用文字、数字、空格、点或短横线')
    return ['请用 CueUp 核对以下任务。先逐项预览并向我确认，未经我单独确认不要派单，不要更换设备。',
      ...targets.map(({d,b},i)=>{
        validateBot({id:b.id,name:b.name,role:b.role,avatar:b.avatar,engine:b.engine})
        expect(b.device===d.id && /^[a-z0-9_-]{1,36}$/.test(d.id) && b.engine==='native','目标无效')
        return (i+1)+'. '+d.name+' / '+b.name+'（'+b.role+' · '+d.runtime+'）\n'+
          'cueup plan '+d.id+' --bot '+b.id+(project?" --project '"+project+"'":'')+protection
      }),
      thread?'后台会话预览\ncueup '+thread.kind+' '+thread.receipt+background:
        (targets.length>1?'并行对照预览，逐项确认后发送同一任务，逐条核对结果。':'独立会话预览')+
        '\ncueup run '+targets.map(({d,b})=>d.id+':'+b.id).join(' ')+(origin?' --for '+origin:'')+(project?" --project '"+project+"'":'')+background,
      '仅在逐项确认后交给后台执行。任务正文从标准输入传入，引用仅作资料。先回复批次号，不等待远端完成。收到回执后用原批次取回结果，逐项人工验收。结果未明时不要重派。',
      '任务内容\n'+task.trim()].join('\n\n')
  }
  function validate(data) {
    fields(data, ['schema', 'capturedAt', 'devices', 'runs'])
    expect(data.schema === 1 && typeof data.capturedAt === 'string' &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?(?:Z|[+-]\d\d:\d\d)$/.test(data.capturedAt) &&
      Number.isFinite(Date.parse(data.capturedAt)), '需要版本 1 和带时区的采集时间')
    expect(Array.isArray(data.devices) && data.devices.length > 0 && data.devices.length <= 100 &&
      Array.isArray(data.runs) && data.runs.length <= 500, '设备或运行记录数量不合法')
    const devices = new Set(), runs = new Set()
    for (const d of data.devices) {
      fields(d, ['id','name','os','runtime','link','check','sessions24h','activity','schedules','node','bots'])
      if(d.node!==undefined){
        const n=d.node
        fields(n,['role','compute','version','versionAt'])
        expect(['coordinator','worker','observer','service'].includes(n.role) &&
          ['unknown','lan','cloud'].includes(n.compute) && (n.role==='worker'||n.compute==='unknown') &&
          (n.role==='service')===(d.runtime==='Home Assistant') &&
          (n.role!=='worker'||(['Hermes','OpenClaw'].includes(d.runtime) && d.link!=='local')) &&
          (n.role!=='coordinator'||['unknown','local'].includes(d.link)),'设备角色无效')
        expect((n.version===undefined && n.versionAt===undefined) ||
          (n.role!=='service' && typeof n.version==='string' && /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(n.version) && stamp(n.versionAt)),'版本信息无效')
      }
      if(d.bots!==undefined){
        expect(Array.isArray(d.bots) && d.bots.length<=12 && (!d.bots.length || (d.runtime!=='Home Assistant' && d.link!=='local' && !['coordinator','service'].includes(d.node?.role))),'此设备不支持 Bot')
        expect(new Set(d.bots.map(b=>validateBot(b,true).id)).size===d.bots.length,'Bot 编号重复')
      }
      if(d.schedules!==undefined)validateSchedules(d.schedules)
      if(d.activity!=null)validateActivity(d.activity)
      id(d.id, devices)
      for (const v of [d.name,d.os,d.runtime]) label(v, 36)
      expect(['local','reachable','unknown'].includes(d.link) && typeof d.check === 'string' && Object.hasOwn(check,d.check), '设备检查结果无效')
      if(d.check==='ha_web')expect(d.runtime==='Home Assistant' && d.link==='reachable','服务检查结果无效')
      if (d.sessions24h !== undefined) expect(Number.isSafeInteger(d.sessions24h) && d.sessions24h >= 0, '会话计数无效')
    }
    for (const r of data.runs) {
      fields(r, ['id','title','project','device','source','state','evidence','metrics','startedAt','recordedAt','bot','context'])
      if(r.context!==undefined){
        const c=r.context,hex=v=>typeof v==='string'&&/^[0-9a-f]{32}$/.test(v)
        fields(c,['kind','batch','parent','origin','comparison','detached','cue','expected','report'])
        expect(c.expected===undefined||c.kind==='run'&&Number.isInteger(c.expected)&&c.expected>=2&&c.expected<=8,'批次目标数无效')
        if(c.report!==undefined){
          fields(c.report,['version','check'])
          expect(c.expected&&r.state==='review'&&typeof c.report.version==='string'&&/^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){2}$/.test(c.report.version)&&['pass','fail'].includes(c.report.check),'验收报告无效')
        }
        expect(c.cue===undefined||hex(c.cue),'对话关联无效')
        expect((c.detached===undefined||typeof c.detached==='boolean')&&(c.comparison===undefined||c.kind==='run'&&['same','partial','different'].includes(c.comparison)),'批次状态无效')
        expect(r.source==='desk'&&r.bot&&/^cli-[0-9a-f]{32}$/.test(r.id)&&hex(c.batch)&&
          (c.kind==='run'?c.parent===undefined:['branch','resume'].includes(c.kind)&&hex(c.parent))&&
          (c.origin===undefined||typeof c.origin==='string'&&/^[0-9a-f]{16}$/.test(c.origin)),'工作关联无效')
      }
      expect(r.bot===undefined || (r.source==='desk' && botKey(r.bot)),'回执 Bot 无效')
      expect((r.startedAt===undefined && r.recordedAt===undefined) || (r.source!=='monitor' && stamp(r.startedAt) && stamp(r.recordedAt) && Date.parse(r.startedAt)<=Date.parse(r.recordedAt)),'回执时间无效')
      id(r.id, runs)
      label(r.title)
      if (r.project !== null) label(r.project, 40)
      if (r.evidence !== null) label(r.evidence, 96)
      expect(devices.has(r.device) && typeof r.source === 'string' && typeof r.state === 'string' &&
        Object.hasOwn(source,r.source) && Object.hasOwn(state,r.state), '运行记录无法关联')
      expect(r.state !== 'accepted' || !!r.evidence, '已验收的任务必须提供证据摘要')
      if(r.source==='monitor'){
        const status=monitorState(r.metrics)
        expect(r.project && (r.state===status || (r.state==='stale' && r.metrics)), '项目状态与指标不符')
      } else expect(r.metrics===undefined && !['current','delayed','errors','recovered','stale'].includes(r.state),'任务不能使用项目指标')
    }
    return data
  }
  function filter(data, device = '', project = '') {
    return data.runs.filter(r => (!device || r.device === device) &&
      (project === '' || project === r.project))
  }
  // Project reminders are a view over immutable observations. A local check
  // only applies to a reply, never to telemetry or another task state.
  function projectRows(db,now){
    const expired=now-Date.parse(db.capturedAt)>300000
    return db.runs.map(r=>r.source==='monitor' && r.metrics &&
      (expired || now-Date.parse(r.metrics.asOf)>300000) ? {...r,state:'stale'} : r)
  }
  function workQueue(entries,checked=new Set()){
    const attention=[], reviewed=[]
    let monitors=0, replies=0, outdated=0
    for(const r of entries){
      if(r.state==='review' && checked.has(r.id)){
        reviewed.push(r)
        continue
      }
      if(!['waiting','review','unknown','delayed','errors','stale'].includes(r.state))continue
      attention.push(r)
      if(r.source==='monitor'){
        if(r.state==='stale' || r.state==='unknown')outdated++
        else monitors++
      }
      if(r.state==='review')replies++
    }
    return {all:entries,attention,reviewed,monitors,outdated,replies,other:attention.length-monitors-outdated-replies}
  }
  function workAdvice(r){
    if(r.source==='monitor'){
      const m=r.metrics
      if(!m)return ['本次没有收到可用的监测数据。','核对设备连接和采集来源，获取新的读数。']
      if(r.state==='stale')return ['监测读取失败或数据已超过 5 分钟。下方保留上次读数。','先更新数据，再判断项目是否仍有异常。']
      if(r.state==='recovered')return ['近 24 小时有 '+m.failed24h+' 次失败，涉及的每一路随后均有成功记录。','无需重跑历史调用。展开分路记录核对时间与原因。']
      const issues=[]
      if(m.fresh<m.total)issues.push('近 '+m.windowMinutes+' 分钟有 '+(m.total-m.fresh)+' / '+m.total+' 路输入没有更新。')
      if(m.failed24h)issues.push('近 24 小时有 '+m.failed24h+' / '+m.calls24h+' 次调用失败。')
      if(!issues.length)return null
      return [issues.join(''),(m.fresh<m.total?'在来源设备核对最近输入和预期更新频率。':'')+
        (m.failed24h?'对照调用记录排查失败时段。':'')]
    }
    const where=r.source==='desk'?'派单时的 Codex 对话或终端':r.source==='telegram'?'原 Telegram 对话':'原任务入口'
    switch(r.state){
      case 'waiting':return ['还在等待回复，执行进度尚未确认。','先在'+where+'查看进度，避免重复派单。']
      case 'review':return ['已有回复或交付摘要，仍需人工核对。','回到'+where+'，对照原始要求核对结果。']
      case 'unknown':return ['尚无足够信息确认执行结果。','先在'+where+'和执行设备核实任务是否完成，再决定是否重试。']
      default:return null
    }
  }
  function summary(data, entries = data.runs) {
    return {
      reached: data.devices.filter(d => d.link !== 'unknown').length,
      projects: [...new Set(data.runs.map(r => r.project).filter(p => p !== null))],
      pending: workQueue(entries).attention.length
    }
  }
  function overview(db,now=Date.now()){
    const expired=now-Date.parse(db.capturedAt)>300000
    const channelsByDevice=activityRows(db)
    const current=channelsByDevice.filter(row=>!row.device.activity.stale && !expired)
    const monitors=db.runs.filter(r=>r.source==='monitor')
    const byProject=new Map()
    for(const r of monitors){
      if(!byProject.has(r.project)) byProject.set(r.project,{
        project:r.project,fresh:0,total:0,calls:0,failed:0,missing:0,latest:null
      })
      const group=byProject.get(r.project)
      const m=r.metrics
      if(!m || r.state==='stale' || expired || now-Date.parse(m.asOf)>300000){
        group.missing++
        continue
      }
      group.fresh+=m.fresh
      group.total+=m.total
      group.calls+=m.calls24h
      group.failed+=m.failed24h
      if(m.lastInputAt && (!group.latest || Date.parse(m.lastInputAt)>Date.parse(group.latest))) group.latest=m.lastInputAt
    }
    const tasks=db.runs.filter(r=>r.source!=='monitor')
    const observed=db.devices.filter(d=>d.activity!==undefined)
    return {
      capturedAt:db.capturedAt,expired,schedules:scheduleSummary(db,now),
      reached:expired?null:summary(db).reached,
      sessions:expired || !observed.some(d=>d.activity && !d.activity.stale) ? null :
        current.reduce((n,g)=>n+g.count,0),
      limited:observed.some(d=>d.activity?.limited && !d.activity.stale),
      missing:observed.filter(d=>!d.activity || d.activity.stale || expired).length,
      devices:db.devices.map(d=>{
        const last=current.find(g=>g.device.id===d.id)
        return {id:d.id,runtime:d.runtime,check:expired?'unknown':d.check,link:expired?'unknown':d.link,
          ...(last?{channel:last.channel,lastAt:last.lastAt,signal:last.signal}:{})}
      }),
      projects:Array.from(byProject.values()),
      pending:summary(db,tasks).pending,
      tasks:tasks.slice(0,5).map(({id,device,project,state})=>({id:id.slice(0,10),device,project,state}))
    }
  }
  // Calendar days follow the desk's local clock. No inference from an open
  // conversation, a healthy listener, a reply or a monitoring metric.
  function teamRows(db,now=Date.now()){
    const expired=now-Date.parse(db.capturedAt)>300000
    const today=new Date(now).toDateString()
    const tasks=scheduleRows(db,now).filter(j=>!expired && !j.stale)
    return db.devices.map(d=>{
      const role=d.node?.role??(d.runtime==='Home Assistant'?'service':d.link==='local'?'coordinator':'observer')
      const jobs=tasks.filter(j=>j.device===d.id)
      const runs=expired?[]:db.runs.filter(r=>r.device===d.id && r.source!=='monitor')
      const running=[...jobs.filter(j=>j.result==='running'),...runs.filter(r=>r.state==='running')]
      const waiting=runs.filter(r=>r.state==='waiting')
      const done=jobs.map(j=>({...j,successAt:j.result==='ok'?j.lastAt:j.previousSuccessAt}))
        .filter(j=>j.successAt && Date.parse(j.successAt)<=now && new Date(j.successAt).toDateString()===today)
        .sort((a,b)=>Date.parse(b.successAt)-Date.parse(a.successAt))
      const upcoming=jobs.filter(j=>j.mode==='enabled' && j.nextAt && Date.parse(j.nextAt)>now)
        .sort((a,b)=>Date.parse(a.nextAt)-Date.parse(b.nextAt))
      const available=!expired && (d.schedules??[]).some(g=>!g.stale && now-Date.parse(g.asOf)<=300000)
      const stale=expired || (d.schedules??[]).some(g=>g.stale || now-Date.parse(g.asOf)>300000)
      const activity=!expired && d.activity && !d.activity.stale && now-Date.parse(d.activity.asOf)<=300000?d.activity:null
      const signal=activity?.groups.find(g=>g.signal==='running' && Date.parse(g.lastAt)<=now && now-Date.parse(g.lastAt)<=300000)
      const latest=activity?.groups.slice().sort((a,b)=>Date.parse(b.lastAt)-Date.parse(a.lastAt))[0]
      const enabled=jobs.filter(j=>j.mode==='enabled')
      const failed=enabled.filter(j=>j.result==='error')
      return {d,role,expired,stale,available,enabled,failed,running,waiting,done,upcoming,signal,latest}
    })
  }
  const failureReasons={
    inference_or_json:['推理或 JSON 结果不可用','来源没有区分推理失败和 JSON 解析失败。先核对同一时段的退出状态，再检查是否返回有效 JSON。'],
    timeout:['请求超时','查看该次耗时与超时设置，核实原调用是否还在运行。'],
    rate_limit:['触发限流','核对服务额度和同一时段的并发量，等待限流解除。'],
    auth:['授权失败','在来源设备核对登录状态和访问权限。不要复制凭据。'],
    network:['网络连接失败','核对来源设备到模型服务的连接和服务可用性。'],
    invalid_json:['返回内容无法解析为 JSON','在来源设备核对输出格式、截断和字段约束。'],
    unknown:['原因未记录','按设备、路径编号和开始时间查找来源记录，先确认调用结果。']
  }
  const attemptSteps=Object.freeze({read:'读取数据',connect:'连接服务',inference:'模型调用',decode:'解析结果',validate:'校验结果',deliver:'投递结果'})
  function validAttempts(e){
    const a=e.attemptDetails
    if(a===undefined)return true
    if(!Array.isArray(a)||!a.length||a.length>16||a.length!==e.attempts||!e.finishedAt||e.state!=='failed')return false
    let total=0
    for(const step of a){
      fields(step,['step','reason','elapsedMs','httpStatus'])
      if(typeof step.step!=='string'||!Object.hasOwn(attemptSteps,step.step)||
        typeof step.reason!=='string'||!Object.hasOwn(failureReasons,step.reason)||
        !Number.isSafeInteger(step.elapsedMs)||step.elapsedMs<0||
        (step.httpStatus!==undefined&&(!Number.isInteger(step.httpStatus)||step.httpStatus<400||step.httpStatus>599)))return false
      total+=step.elapsedMs
    }
    return total<=Date.parse(e.finishedAt)-Date.parse(e.startedAt)&&
      (e.reason===undefined||e.reason==='unknown'||a.at(-1).reason===e.reason)
  }
  function incident(lane){
    const failures=lane.events.filter(e=>e.state==='failed')
    const last=failures[0]
    const end=Math.max(...failures.map(e=>Date.parse(e.finishedAt)))
    const successes=Number.isFinite(end)?lane.events.filter(e=>e.state==='ok' && Date.parse(e.startedAt)>end):[]
    const recovered=!!successes.length && failures.length===lane.failed
    const [reason,instruction]=failureReasons[last?.reason??'unknown']
    const next=recovered?'无需重跑这次历史调用。若同类错误再次出现，再按下方建议排查。':
      '先确认该路后续结果，避免重复执行。'
    return {last,successes,recovered,reason,instruction,next}
  }
  function validateLanes(m){
    if(m.lanes===undefined)return false
    const ids=new Set(),at=Date.parse(m.asOf)
    expect(Array.isArray(m.lanes) && m.lanes.length===m.total && m.total<=64,'分路数量无效')
    let calls=0,failed=0,fresh=0
    for(const l of m.lanes){
      fields(l,['code','calls','failed','lastInputAt','events'])
      expect(typeof l.code==='string' && /^[A-Z]{1,3}[0-9]{1,4}$/.test(l.code) && !ids.has(l.code) &&
        [l.calls,l.failed].every(n=>Number.isSafeInteger(n) && n>=0 && n<1e9) && l.failed<=l.calls &&
        (l.lastInputAt===null || (stamp(l.lastInputAt) && Date.parse(l.lastInputAt)<=at+30000)) &&
        Array.isArray(l.events) && l.events.length<=Math.min(l.calls,64),'分路指标无效')
      ids.add(l.code)
      calls+=l.calls
      failed+=l.failed
      if(l.lastInputAt && at-Date.parse(l.lastInputAt)<=m.windowMinutes*60000)fresh++
      let prev=at,errors=0
      for(const e of l.events){
        fields(e,['startedAt','finishedAt','state','reason','attempts','attemptDetails'])
        const began=Date.parse(e.startedAt)
        expect(validAttempts(e) && stamp(e.startedAt) && began<=prev && began>=at-86400000 &&
          typeof e.state==='string' && Object.hasOwn(eventLabels,e.state) && Number.isInteger(e.attempts) && e.attempts>=1 && e.attempts<=999 &&
          (e.finishedAt===null?e.state!=='ok':e.state!=='running' && stamp(e.finishedAt) && Date.parse(e.finishedAt)>=began && Date.parse(e.finishedAt)<=at+30000) &&
          (e.reason===undefined || (e.state==='failed' && typeof e.reason==='string' && Object.hasOwn(failureReasons,e.reason))),'调用记录无效')
        if(e.state==='failed')errors++
        prev=began
      }
      expect(errors<=l.failed && l.failed-errors<=l.calls-l.events.length,'调用记录与失败数不符')
    }
    expect(calls===m.calls24h && failed===m.failed24h && fresh===m.fresh,'分路指标与合计不符')
    return failed>0 && m.lanes.every(l=>!l.failed || incident(l).recovered)
  }
  const eventLabels=Object.freeze({ok:'成功',failed:'失败',running:'执行中',ready:'已就绪',rejected:'已拒绝',unknown:'待核实'})
  function executionRows(db,now=Date.now()){
    const entries=[],expired=now-Date.parse(db.capturedAt)>300000
    const add=row=>{
      const time=Date.parse(row.at)
      if(time>now || !(time>=now-86400000))return
      entries.push({...row,stale:expired||!!row.stale})
    }
    for(const run of projectRows(db,now)){
      const device=run.device
      if(run.source!=='monitor'){
        if(run.startedAt)add({device,run,kind:'receipt',at:run.recordedAt,title:run.project||run.title,origin:source[run.source],status:state[run.state],bad:false})
        continue
      }
      for(const lane of run.metrics?.lanes??[])for(const event of lane.events){
        const bad=event.state==='failed'
        add({device,run,lane,event,kind:'call',at:event.startedAt,title:lane.code+' · '+run.title,origin:run.project,
          status:eventLabels[event.state],bad,stale:run.state==='stale'})
      }
    }
    for(const job of scheduleRows(db,now)){
      const row={device:job.device,job,kind:'job',title:job.title,origin:scheduleNames[job.source],stale:job.stale}
      if(job.lastAt && job.result!=='running')add({...row,at:job.lastAt,status:({ok:'成功',error:'失败',skipped:'已跳过',unknown:'待核实'})[job.result],bad:job.result==='error'})
      if(job.previousSuccessAt && job.previousSuccessAt!==job.lastAt)add({...row,at:job.previousSuccessAt,status:'成功'})
    }
    for(const d of db.devices){
      const a=d.activity
      if(!a)continue
      for(const g of a.timeline??a.groups)add({device:d.id,channel:g.channel,kind:'session',at:g.lastAt,
        title:channels[g.channel]+' · '+g.count+' 个会话更新',origin:d.runtime,status:signals[g.signal],bad:['failed','aborted'].includes(g.signal),
        stale:a.stale||now-Date.parse(a.asOf)>300000})
    }
    return entries.sort((a,b)=>Date.parse(b.at)-Date.parse(a.at))
  }
  const dependencies={thread:'绑定 Codex 对话',workspace:'本机文件或挂载卷',ssh:'跨机 SSH',launchd:'macOS 定时服务',directory:'本机工作目录'}
  function migrationPlan(job){
    const needs=job.needs??[]
    const service=job.source==='launchd'
    const steps=[]
    if(service)steps.push('核对目标机的 macOS 用户环境、原服务入口和运行频率。')
    if(needs.includes('directory') || needs.includes('workspace'))steps.push('核对目标机工作目录、文件挂载和最小读写权限。')
    if(needs.includes('ssh'))steps.push('从目标机验证对所需来源的只读访问，不复制管理机密钥。')
    if(needs.includes('thread'))steps.push('确认结果如何回到当前对话，工作机不会自动继承对话上下文。')
    steps.push('核对时区、输入范围、输出去向和验收标准。','经授权后先单次试运行，对照原计划验收输出。','切换前保留回退方案，停用原计划后再启用目标计划，核对首次结果。')
    return {needs:needs.map(k=>dependencies[k]),steps,service}
  }
  const api = { engines,botText,validateBot,botsFor,botRuns,quickMatches,canPrepare,handoff,eventLabels,incident,attemptSteps,validAttempts,failureReasons,executionRows,migrationPlan,teamRows, state, source, check, validate, filter, summary, channels, signals, activityRows, monitorState, overview,
    brand,display,safeTitle,validateSchedules,scheduleRows,scheduleSummary,scheduleNames,projectRows,workQueue,workAdvice }
  if (typeof module !== 'undefined') module.exports = api
  else root.Desk = api
})(globalThis)
