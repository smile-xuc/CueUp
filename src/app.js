;(() => {
  'use strict'
  const $ = id => document.getElementById(id)
  const { validate, summary, filter, state, source, check, channels, signals, activityRows } = window.Desk
  const data = JSON.parse($('data').textContent)
  const live = data.live === true && location.protocol === 'http:'
  $('pick').hidden = live
  $('snap').textContent = live ? '我的设备' : '本地快照'
  let snapshot = data.snapshot && validate(data.snapshot)
  const firstTab = db => live || db?.runs.some(r=>r.source==='monitor') ? 'overview' :
    db?.devices.some(d=>d.activity!==undefined) ? 'activity' : 'devices'
  let demo = !snapshot, tab = demo ? 'overview' : firstTab(snapshot), selected = '', project = '', channel = ''
  if (live && ['#projects','#devices','#activity','#overview'].includes(location.hash)) tab=location.hash.slice(1)
  const sample = validate(data.sample)
  const evidence = {
    process: '采集时看到了助手进程，未验证它是否正在执行任务。',
    listener: '采集时本机 Gateway 端口在监听。活动汇总单独检查。',
    cli: '采集时找到了可执行的命令，未向模型发送请求。',
    unknown: '此次没有可用的运行时证据。'
  }
  const links = { local: '本机', reachable: '可连接', unknown: '未确认' }
  const nameOf = d => d.name + ' · ' + d.runtime
  const time = iso => new Date(iso).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})
  function node(tag, cls, label) {
    const n = document.createElement(tag)
    if (cls) n.className = cls
    if (label !== undefined) n.textContent = label
    return n
  }
  function pair(title, value) {
    const row = node('div','pair')
    row.append(node('span','',title), node('strong','',value))
    return row
  }
  function icon(os) {
    const host = node('span', 'icon')
    const screen = node('span', os === 'macOS' ? 'screen' : os === 'Windows' ? 'screen panes' : 'screen term')
    if (os === 'Linux') screen.textContent = '>_'
    host.append(screen)
    host.setAttribute('aria-hidden','true')
    return host
  }
  function pill(text, kind) { return node('span','pill '+kind,text) }
  function buttonRow(key, main, sub, col, tag, image) {
    const b = node('button','item')
    b.setAttribute('aria-pressed',String(key === selected))
    const title = node('span','itemtitle')
    title.append(node('strong','',main),node('small','',sub))
    b.append(image,title,node('span','col',col),tag)
    b.onclick=()=> {
      selected=key
      render()
      $('list').querySelector('[aria-pressed=true]')?.focus({preventScroll:true})
      if (matchMedia('(max-width:850px)').matches) $('detail').scrollIntoView({block:'nearest'})
    }
    return b
  }
  function detailDevice(d, db) {
    const matches = filter(db,d.id)
    const el = $('detail')
    el.append(node('div','kicker','设备详情'),node('h2','',d.name),
      pair('操作系统',d.os),pair('助手',d.runtime),pair('检查结果',check[d.check]))
    if (d.sessions24h !== undefined) el.append(pair('24h 新会话',String(d.sessions24h)))
    el.append(node('p','explain',evidence[d.check]))
    if(d.activity===null)el.append(node('p','warning','活动读取失败，目前没有可用记录。'))
    if(d.activity){
      el.append(node('div','kicker',d.activity.stale?'上次活动 · 已过期':'近 24 小时有活动的会话'))
      if(!d.activity.groups.length)el.append(node('small','','未发现会话更新'))
      for(const g of d.activity.groups){
        const b=node('button','jump',channels[g.channel]+' · '+g.count+' 个会话 →')
        b.onclick=()=>{tab='activity';channel='';selected=d.id+':'+g.channel;render()}
        el.append(b)
      }
    }
    if (matches.length) {
      el.append(node('div','kicker','关联工作'))
      matches.forEach(r=>{
        const b = node('button','jump',r.title + '  →')
        b.onclick=()=>{ tab='projects';project='';selected=r.id;render() }
        el.append(b)
      })
    } else el.append(node('small','','未提供任务记录，无法判断是否空闲。'))
  }
  function renderActivity(db) {
    const list=$('list'), detail=$('detail')
    const enabled=db.devices.filter(d=>d.activity!==undefined)
    const missing=enabled.filter(d=>!d.activity || d.activity.stale)
    const partial=enabled.filter(d=>d.activity?.limited && !d.activity.stale)
    const all=activityRows(db)
    const rows=activityRows(db,channel)
    const current=rows.filter(r=>!r.device.activity.stale)
    const count=current.reduce((n,r)=>n+r.count,0)
    const available=enabled.length-missing.length
    $('heading').textContent='最近活动'
    $('caption').textContent=enabled.length?'近 24 小时 · '+enabled.length+' 台设备开启采集，'+available+' 台已更新。':'在私人设备清单中为 Hermes 或 OpenClaw 开启活动采集。'
    $('count').replaceChildren(node('strong','',available ? String(count)+(partial.length?'+':'') : '—'),node('span','',channel?channels[channel]+' 活动会话':'有更新的会话'))
    const choices=Object.keys(channels).filter(c=>c===channel||all.some(a=>a.channel===c))
    $('channel').replaceChildren(new Option('全部入口',''),...choices.map(c=>new Option(channels[c],c)))
    $('channel').value=channel
    $('channel').hidden=!choices.length
    const details=[]
    if(missing.length)details.push(missing.map(d=>d.name).join('、')+' 未更新，旧记录未计入合计。')
    if(partial.length)details.push('部分设备只统计了最近 100 条记录。')
    $('notice').textContent=details.join(' ')
    $('notice').hidden=!details.length
    if (!rows.length) {
      const message=!enabled.length?'尚未启用活动采集':available?'当前范围没有会话更新':'暂时无法读取活动'
      list.append(node('h2','blank',message),node('p','empty',channel?'切换至全部入口查看其他记录。':'此处只统计已开启活动采集的设备。'))
      detail.append(node('h2','','关于活动'),node('p','explain','会话更新不代表正在执行任务。设备状态和项目交付分别显示在对应页面。'))
      return
    }
    const active=rows.find(r=>r.id===selected)||rows[0]
    selected=active.id
    for(const row of rows){
      const d=row.device
      const exceptional=['failed','running','aborted'].includes(row.signal) && !d.activity.stale
      const label=channels[row.channel]+' · '+d.runtime+(exceptional?' · '+row.count+' 个会话':'')
      const tag=d.activity.stale ? pill('已过期','unknown') : exceptional ?
        pill(signals[row.signal],row.signal) : pill(row.count+' 个会话',row.channel==='telegram'?'running':'quiet')
      list.append(buttonRow(row.id,d.name,label,time(row.lastAt),tag,icon(d.os)))
    }
    const d=active.device
    detail.append(node('div','kicker',d.activity.stale?'上次记录 · 已过期':'最近一条记录 · 仅观察'),
      node('h2','',channels[active.channel]+' · '+d.name),
      pair('最近更新',time(active.lastAt)),pair('记录状态',signals[active.signal]),pair('该入口的会话数',String(active.count)),
      pair('采集时间',time(d.activity.asOf)))
    const origin=active.channel==='telegram'?'仍在原 Telegram 对话中控制。':''
    const scope=d.runtime==='Hermes'?'会话可能跨多轮对话，未结束不代表忙碌。':'助手记录的状态不能代替交付验收。'
    detail.append(node('p','explain',origin+scope),node('small','','仅汇总数量、时间和状态，不显示正文、用户或会话标识。'))
    const jump=node('button','jump','查看设备 →')
    jump.onclick=()=>{tab='devices';selected=d.id;render()}
    detail.append(jump)
  }
  function trend(m,full=false) {
    const chart=node('span',full?'trend full':'trend')
    const max=Math.max(1,...m.buckets.map(b=>b.calls))
    const description=[]
    m.buckets.forEach(({calls,failed},i)=>{
      const start=Date.parse(m.asOf)-(6-i)*14400000
      const label=time(start)+' 至 '+time(start+14400000)+' · '+calls+' 次调用，'+failed+' 次失败'
      const bar=node('span','bucket')
      bar.title=label
      const value=node('span',failed?'bar-value failed':'bar-value')
      value.style.height=(calls?Math.max(6,calls/max*100):0)+'%'
      const track=node('span','track')
      track.append(value)
      if(full)bar.append(node('span','digits',String(calls)))
      bar.append(track)
      if(full)bar.append(node('span','tick',new Date(start).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false})))
      chart.append(bar)
      description.push(label)
    })
    chart.setAttribute('role','img')
    chart.setAttribute('aria-label',description.join('。'))
    return chart
  }
  function renderOverview(db) {
    const home=$('home')
    const info=window.Desk.overview(db,live && !demo?Date.now():Date.parse(db.capturedAt))
    const device=id=>db.devices.find(d=>d.id===id)
    $('heading').textContent='工作总览'
    $('caption').textContent='检查于 '+time(db.capturedAt)+' · '+(info.expired?'设备状态待刷新':
      info.sessions===null?'暂无活动汇总':'近 24 小时有 '+info.sessions+(info.limited?'+':'')+' 个会话更新'+(info.missing?'，'+info.missing+' 台采集未更新':''))+
      ' · '+info.pending+' 项工作待关注'
    $('count').replaceChildren(node('strong','',info.expired?'—':info.reached+' / '+db.devices.length),node('span','','采集时可达'))
    const go=(view,id='',scope='')=>{
      selected=id
      project=scope
      channel=''
      tab=view
      render()
      if(id && matchMedia('(max-width:850px)').matches)$('detail').scrollIntoView({block:'start'})
    }
    function panel(title,caption,view){
      const card=node('section','panel')
      const header=node('div','panel-heading')
      const jump=node('button','see',caption+' →')
      jump.onclick=()=>go(view)
      header.append(node('h2','',title),jump)
      card.append(header)
      return card
    }
    const left=node('div','stack'),right=node('div','stack')
    const projects=panel('定时项目','全部项目','projects')
    for(const p of info.projects){
      const heading=node('div','project-head')
      const status=p.total ? p.fresh+' / '+p.total+' 路有更新'+(p.missing?' · 缺 '+p.missing+' 组':'') : '数据待更新'
      heading.append(node('strong','',p.project),node('span','',status))
      projects.append(heading)
      for(const r of filter(db,'',p.project).filter(r=>r.source==='monitor')){
        const m=r.metrics
        const old=info.expired || r.state==='stale' || (m && live && !demo && Date.now()-Date.parse(m.asOf)>300000)
        const b=node('button','monitor-row')
        b.onclick=()=>go('projects',r.id,p.project)
        const title=node('span','itemtitle')
        title.append(node('strong','',r.title),node('small','',device(r.device).name+
          (m?.lastInputAt?' · 输入 '+time(m.lastInputAt):'')))
        b.append(title,m?.buckets && !old?trend(m):node('span','col',m && !old?m.calls24h+' 次调用':'—'),
          old?pill('已过期','stale'):pill(state[r.state],r.state))
        projects.append(b)
      }
      if(p.total)projects.append(node('p','metric-note','24h · '+p.calls+' 次调用，'+p.failed+' 次失败'+(p.missing?' · 已排除缺失组':'')+' · 点开查看时段'))
    }
    if(!info.projects.length)projects.append(node('p','muted','接入定时项目后，可以在这里查看输入更新和调用记录。'))
    const tasks=panel('任务与回执','查看记录','projects')
    const jobs=db.runs.filter(r=>r.source!=='monitor')
    for(const r of jobs.slice(0,5)){
      const b=node('button','summary-row')
      const title=node('span','itemtitle')
      title.append(node('strong','',r.project??'待归属'),node('small','',device(r.device).name+' · '+r.title))
      b.append(title,pill(state[r.state],r.state))
      b.onclick=()=>go('projects',r.id,r.project)
      tasks.append(b)
    }
    if(!jobs.length)tasks.append(node('p','muted','暂无任务回执。通过管理机派单后，状态会在这里更新。'))
    left.append(projects,tasks)
    const machines=panel('设备与助手','查看设备','devices')
    for(const d of info.devices){
      const b=node('button','summary-row')
      const title=node('span','itemtitle')
      title.append(node('strong','',device(d.id).name),node('small','',d.runtime+' · '+check[d.check]))
      b.append(icon(device(d.id).os),title,pill(info.expired?'待刷新':links[d.link],d.link))
      b.onclick=()=>go('devices',d.id)
      machines.append(b)
    }
    const activity=panel('最近活动','全部入口','activity')
    const rows=activityRows(db).filter(r=>!r.device.activity.stale && !info.expired)
    for(const g of rows.slice(0,3)){
      const b=node('button','summary-row')
      const title=node('span','itemtitle')
      title.append(node('strong','',channels[g.channel]),node('small','',g.device.name+' · '+signals[g.signal]))
      b.append(title,node('span','col',time(g.lastAt)))
      b.onclick=()=>go('activity',g.id)
      activity.append(b)
    }
    if(!rows.length)activity.append(node('p','muted','暂无可用的近期活动。'))
    right.append(machines,activity)
    home.replaceChildren(left,right)
  }
  function detailRun(r,d) {
    const el = $('detail')
    el.append(node('div','kicker','工作详情'),node('h2','',r.title),
      pair('项目',r.project ?? '待归属'),pair('发起入口',source[r.source]),pair('进度',state[r.state]),
      node('p','explain',r.evidence || '暂未收到交付证据。'),
      node('small','',r.source==='telegram'?'单机直控，请在原 Telegram 对话继续。':'本页仅查看记录，不会发起操作。'))
    if (r.source==='monitor'){
      const m=r.metrics
      el.replaceChildren(node('div','kicker',r.project+' · '+d.name),node('h2','',r.title))
      if(r.state==='stale')el.append(node('p','warning','数据已过期，下面是上次的记录。'))
      if(!m)el.append(node('p','warning','本次未收到项目数据。'))
      else el.append(pair('近 '+m.windowMinutes+' 分钟有更新',m.fresh+' / '+m.total),
        pair('最近输入',m.lastInputAt?time(m.lastInputAt):'暂无'),
        pair('最近一次结束',m.lastFinishedAt?time(m.lastFinishedAt):'暂无'),
        pair('24h 调用记录',String(m.calls24h)),pair('其中失败',String(m.failed24h)),
        pair('采集时间',time(m.asOf)))
      if(m?.buckets)el.append(node('small','','近 24 小时调用 · 每 4 小时一组'),trend(m,true),
        node('small','','下方为时段开始时间，橙色表示该时段有失败。'))
      if(r.evidence)el.append(node('p','explain',r.evidence))
    }
    const b = node('button','jump',(r.source==='monitor'?d.name:nameOf(d))+'  →')
    b.onclick=()=>{tab='devices';selected=d.id;render()}
    el.append(b)
  }
  function checkAge(){
    $('age').hidden=!live || demo || Date.now()-Date.parse(snapshot.capturedAt)<=300000
  }
  function render() {
    checkAge()
    const db = demo ? sample : snapshot
    if (project!=='' && !db.runs.some(r=>r.project===project)) project=''
    const stats = summary(db, filter(db,'', project)), hardware = tab==='devices'
    $('snap').disabled=!snapshot
    for (const [id,on] of Object.entries({demo,snap:!demo,overview:tab==='overview',devices:hardware,projects:tab==='projects',activity:tab==='activity'})) $(id).setAttribute('aria-pressed',String(on))
    $('refresh').hidden=!live||demo
    $('timer').hidden=!live||demo
    $('notice').hidden=true
    $('channel').hidden=true
    $('mode').textContent=demo?'演示数据  /  虚构设备与任务':live?'我的设备  /  只读检查':'本地快照  /  采集时状态'
    $('heading').textContent=hardware?'设备概览':'项目进展'
    $('caption').textContent=hardware?'查看每台电脑的连接情况和助手状态。':db.runs.length?'沿着同一个项目，查看不同设备上的工作与交付。':'这份快照只包含设备检查结果。'
    if(tab==='projects'){
      const runs=filter(db,'',project)
      const metrics=runs.filter(r=>r.metrics && r.state!=='stale').map(r=>r.metrics)
      if(metrics.length && runs.every(r=>r.source==='monitor' && r.project===runs[0].project)){
        const sum=k=>metrics.reduce((n,m)=>n+m[k],0)
        const coverage=metrics.length<runs.length?' · 部分数据缺失':''
        $('caption').textContent=runs[0].project+' · '+sum('fresh')+' / '+sum('total')+' 路有更新 · 24h 共 '+sum('calls24h')+' 条调用，'+sum('failed24h')+' 条失败'+coverage
      }
    }
    $('date').textContent=demo?'示例内容，与实际设备无关':'采集于 '+new Date(db.capturedAt).toLocaleString('zh-CN',{hour12:false})+(live?($('auto').checked?' · 页面可见时每分钟刷新':' · 手动刷新'):' · 离线报告')
    $('count').replaceChildren()
    if (hardware || db.runs.length) $('count').append(node('strong','',hardware?stats.reached+' / '+db.devices.length:String(stats.pending)),node('span','',hardware?'采集时可达':'需关注的记录'))
    const scope=$('scope')
    scope.hidden=tab!=='projects'||!db.runs.length
    const choices = ['', ...stats.projects]
    if (db.runs.some(r=>r.project===null)) choices.push(null)
    scope.replaceChildren(...choices.map((v,i)=>new Option(i?(v??'待归属'):'全部项目',String(i))))
    scope.value=String(choices.indexOf(project))
    scope.onchange=()=> {project=choices[Number(scope.value)];selected='';render()}
    const list=$('list'),detail=$('detail')
    list.replaceChildren();detail.replaceChildren()
    $('home').hidden=tab!=='overview'
    $('workspace').hidden=tab==='overview'
    $('home').replaceChildren()
    if(tab==='overview')return renderOverview(db)
    if(tab==='activity')return renderActivity(db)
    const entries = hardware ? db.devices : filter(db,'',project)
    if (!entries.length) {
      list.append(node('h2','blank','还没有项目记录'),node('p','empty',live?'助手活动不会自动归入项目。切换到演示数据可以查看跨设备任务。':'导入带项目和运行记录的快照，或切换到演示数据体验项目视图。'))
      detail.append(node('h2','','如何归属项目'),node('p','explain','任务需要明确的项目标识。无法确认归属的会话会单独列出。'))
      return
    }
    const active = entries.find(d=>d.id===selected) || entries[0]
    selected=active.id
    const findDevice = r=>db.devices.find(d=>d.id===r.device)
    if (hardware) {
      entries.forEach(d=>list.append(buttonRow(d.id,d.name,d.os+' · '+d.runtime,check[d.check],pill(links[d.link],d.link),icon(d.os))))
      detailDevice(active,db)
    } else {
      entries.forEach(r=>{
        const col=r.metrics && r.state!=='stale' ? r.metrics.fresh+' / '+r.metrics.total+' 更新' : source[r.source]
        list.append(buttonRow(r.id,r.title,(r.project??'待归属')+' · '+findDevice(r).name,col,pill(state[r.state],r.state),icon(findDevice(r).os)))
      })
      detailRun(active,findDevice(active))
    }
  }
  function switchMode(value) {
    demo=value;tab=demo?'overview':firstTab(snapshot);project='';channel='';selected='';$('error').hidden=true;$('journalError').hidden=true;render()
  }
  $('overview').onclick=()=>{tab='overview';selected='';render()}
  $('devices').onclick=()=>{tab='devices';selected='';render()}
  $('activity').onclick=()=>{tab='activity';selected='';channel='';render()}
  $('channel').onchange=()=>{channel=$('channel').value;selected='';render()}
  $('projects').onclick=()=>{tab='projects';selected='';render()}
  $('demo').onclick=()=>switchMode(true)
  $('snap').onclick=()=>switchMode(false)
  $('refresh').onclick=async()=>{
    const button=$('refresh')
    if(!live || demo || button.disabled)return
    button.disabled=true
    button.textContent='检查中…'
    $('error').hidden=true
    try {
      const response=await fetch('/api/refresh',{
        method:'POST',headers:{'X-CrewUP':'refresh'},redirect:'error',
        signal:AbortSignal.timeout(28000)
      })
      if(!response.ok)throw Error('refresh')
      snapshot=validate(await response.json())
      if(!demo)render()
    } catch {
      if(!demo){
        $('error').hidden=false
        $('error').textContent='刷新未完成，仍显示上次的检查结果。请确认 CrewUP 服务正在运行。'
      }
    } finally {button.textContent='刷新设备';button.disabled=false}
  }
  if(live){
    window.addEventListener('hashchange',()=>{
      const target=location.hash.slice(1)
      if(!demo && ['projects','devices','activity','overview'].includes(target)) $(target).click()
    })
    let syncing=false
    async function sync(){
      if(syncing || demo || document.hidden || $('refresh').disabled)return
      const previous=snapshot
      syncing=true
      try {
        const response=await fetch('/api/status',{headers:{'X-CrewUP':'status'},redirect:'error',signal:AbortSignal.timeout(4000)})
        if(!response.ok)throw Error('status')
        const next=validate(await response.json())
        if(previous!==snapshot || demo || $('refresh').disabled)return
        $('journalError').hidden=true
        if(JSON.stringify(next)!==JSON.stringify(previous)){
          snapshot=next
          render()
        }
      }catch{
        if(!demo)$('journalError').hidden=false
      }finally{syncing=false}
    }
    setInterval(()=>{
      if(demo || document.hidden)return
      const wasHidden=$('age').hidden
      checkAge()
      if(wasHidden!==$('age').hidden && tab==='overview')render()
      sync()
    },5000)
    document.addEventListener('visibilitychange',sync)
    sync()
    let timer
    $('auto').onchange=()=>{
      clearInterval(timer)
      if($('auto').checked)timer=setInterval(()=>{
        if(!document.hidden && !demo)$('refresh').click()
      },60000)
      render()
    }
  }
  $('pick').onclick=()=>$('file').click()
  $('file').onchange=async event=>{
    const file=event.target.files[0]
    if(!file)return
    try {
      if(file.size>524288) throw new Error('过大')
      snapshot=validate(JSON.parse(await file.text()))
      switchMode(false)
    } catch {
      $('error').hidden=false
      $('error').textContent='导入失败。请检查快照格式和 512 KiB 大小限制。原有数据已保留。'
    } finally {event.target.value=''}
  }
  render()
})()
