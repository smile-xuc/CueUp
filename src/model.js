(function (root) {
  'use strict'
  const state = Object.freeze({ running: '执行中', waiting: '待处理', review: '待验收', accepted: '已验收', unknown: '待核实',
    current: '已更新', delayed: '有延迟', errors: '有失败', stale: '已过期' })
  const source = Object.freeze({ desk: '工作台', telegram: 'Telegram', local: '本机', app: '手机 App', monitor: '项目监测' })
  const check = Object.freeze({ process: '进程存在', listener: '端口监听', cli: '命令可用', unknown: '未核实' })
  const channels = Object.freeze({telegram:'Telegram', cron:'定时任务', terminal:'终端', api:'API', other:'其他入口'})
  const signals = Object.freeze({closed:'会话已结束',running:'报告运行中',done:'报告已完成',failed:'报告失败',aborted:'报告中断',unknown:'进度未知'})
  const stamp=s=>typeof s==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(s) && Number.isFinite(Date.parse(s))
  const brand=value=>typeof value==='string'?value.replace(/\bcrewup\b/gi,'CueUp').replaceAll('一个人，也有一支团队。','一声令下，整个团队协同。'):value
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
        fields(job,['title','mode','rate','result','lastAt','nextAt'])
        expect(safeTitle(job.title) && ['enabled','paused','complete','unknown'].includes(job.mode) &&
          ['ok','error','unknown','running','skipped'].includes(job.result) &&
          typeof job.rate==='string' && /^(once|custom|every [1-9]\d{0,8}|cron [0-9*\/?, -]{9,64})$/.test(job.rate) &&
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
    fields(m,['asOf','fresh','total','windowMinutes','lastInputAt','lastFinishedAt','calls24h','failed24h','buckets'])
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
    return m.fresh<m.total ? 'delayed' : m.failed24h ? 'errors' : 'current'
  }
  function validateActivity(a){
    fields(a,['groups','asOf','limited','stale'])
    expect(Array.isArray(a.groups) && a.groups.length<=5 && stamp(a.asOf) &&
      typeof a.limited==='boolean' && typeof a.stale==='boolean','活动快照无效')
    const seen=new Set()
    for(const g of a.groups){
      fields(g,['channel','count','lastAt','signal'])
      expect(typeof g.channel==='string' && Object.hasOwn(channels,g.channel) && !seen.has(g.channel) &&
        Number.isSafeInteger(g.count) && g.count>0 && g.count<1e9 && stamp(g.lastAt) &&
        typeof g.signal==='string' && Object.hasOwn(signals,g.signal),'活动记录无效')
      seen.add(g.channel)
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
  function validate(data) {
    fields(data, ['schema', 'capturedAt', 'devices', 'runs'])
    expect(data.schema === 1 && typeof data.capturedAt === 'string' &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?(?:Z|[+-]\d\d:\d\d)$/.test(data.capturedAt) &&
      Number.isFinite(Date.parse(data.capturedAt)), '需要版本 1 和带时区的采集时间')
    expect(Array.isArray(data.devices) && data.devices.length > 0 && data.devices.length <= 100 &&
      Array.isArray(data.runs) && data.runs.length <= 500, '设备或运行记录数量不合法')
    const devices = new Set(), runs = new Set()
    for (const d of data.devices) {
      fields(d, ['id','name','os','runtime','link','check','sessions24h','activity','schedules'])
      if(d.schedules!==undefined)validateSchedules(d.schedules)
      if(d.activity!=null)validateActivity(d.activity)
      id(d.id, devices)
      for (const v of [d.name,d.os,d.runtime]) label(v, 36)
      expect(['local','reachable','unknown'].includes(d.link) && typeof d.check === 'string' && Object.hasOwn(check,d.check), '设备检查结果无效')
      if (d.sessions24h !== undefined) expect(Number.isSafeInteger(d.sessions24h) && d.sessions24h >= 0, '会话计数无效')
    }
    for (const r of data.runs) {
      fields(r, ['id','title','project','device','source','state','evidence','metrics'])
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
      } else expect(r.metrics===undefined && !['current','delayed','errors','stale'].includes(r.state),'任务不能使用项目指标')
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
  const api = { state, source, check, validate, filter, summary, channels, signals, activityRows, monitorState, overview,
    brand,display,safeTitle,validateSchedules,scheduleRows,scheduleSummary,scheduleNames,projectRows,workQueue,workAdvice }
  if (typeof module !== 'undefined') module.exports = api
  else root.Desk = api
})(globalThis)
