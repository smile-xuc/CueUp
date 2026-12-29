;(() => {
  'use strict'
  const $ = id => document.getElementById(id)
  const { display, scheduleNames, scheduleRows, scheduleSummary, summary, filter, state, source, check, channels, signals, activityRows } = window.Desk
  const data = JSON.parse($('data').textContent)
  const boardLink=()=>/^#board\/([a-f0-9]{32})$/.exec(location.hash)?.[1]
  const openThreadOnLoad=boardLink()
  const balanceOnLoad=location.hash==='#balance'
  const openBoardOnLoad=location.hash==='#board',openInboxOnLoad=location.hash==='#inbox'
  const live = data.live === true && location.protocol === 'http:'
  if(live){
    const mode=$('deskVersion')
    mode.textContent=mode.textContent.replace('本地只读','管理机 · 本地协作')
  }
  $('pick').hidden = live
  let snapshot = display(data.snapshot)
  let guide=null,diagnostics=new Map(), sending=false, candidates=[],boardVersion
  let expanded='', planning=false, computeFilter='', agentFilter=''
  const roles={coordinator:'总调度',worker:'工作机',observer:'仅观察',service:'只读服务'}
  const computeLabels={cloud:'云端',lan:'局域网算力',unknown:'算力未标注'}
  const parts={models:'推理服务',equipment:'设备能力',check:'连接',version:'版本',activity:'活动',schedules:'定时任务',projects:'项目'}
  const causes={identity:'配对身份不匹配或绑定已撤销，请核实原连接。',
    timeout:'检查超时，请稍后重试。',ssh:'SSH 检查失败，请核对设备连接和登录权限。',
    cli:'未找到可执行命令。',process:'未检测到助手进程。',listener:'未检测到 Gateway 端口监听。',
    refused:'连接被拒绝，请检查网页服务是否在端口 8123 运行。',denied:'本机拒绝了连接，请检查 CueUp 的局域网权限。',
    unreachable:'无法到达设备，请检查局域网连接。',connect:'连接失败，请核对设备地址和网络。',address:'设备地址不在私网范围内。',
    request:'无法创建网页检查请求。',transport:'未能读取完整的网页响应。',auth:'访问网页清单需要授权，CueUp 不会自动登录。',
    redirect:'网页清单返回了重定向，CueUp 未跟随。',http:'网页清单返回了异常状态。',too_large:'网页清单超过大小限制。',
    manifest:'未读到有效的网页应用清单。',mismatch:'网页清单与 Home Assistant 不匹配，请核对设备地址。'
  }
  const elapsed=ms=>ms===0?'<1 ms':ms<1000?ms+' ms':(ms/1000).toFixed(2)+' 秒'
  const exact=iso=>iso?new Date(iso).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}):'暂无'
  const pending=id=>diagnostics.get(id)?.pending??[]
  const expired=id=>Date.now()-Date.parse(diagnostics.get(id)?.checkedAt)>300000
  function connection(d){
    if(pending(d.id).includes('check'))return '检查中…'
    if(expired(d.id))return '待刷新'
    const ms=diagnostics.get(d.id)?.checkMs
    return check[d.check]+(ms==null?'':' · '+elapsed(ms))
  }
  function recheck(id){
    const busy=pending(id).includes('check')
    const button=action(busy?'更新中…':'刷新这台设备',()=>requestLive(id),true)
    button.classList.add('recheck')
    button.disabled=busy
    return button
  }
  function diagnostic(el,d){
    if(!live)return
    const info=diagnostics.get(d.id)
    if(info){
      const box=node('div','diagnostic')
      box.append(pair('最近检查',exact(info.checkedAt)),pair('上次成功',exact(info.lastSuccessAt)))
      const timings=Object.keys(parts).flatMap(key=>{
        const ms=info[key+'Ms']
        if(info.pending.includes(key))return [parts[key]+'更新中']
        return ms==null?[]:[parts[key]+' '+elapsed(ms)]
      })
      if(timings.length)box.append(node('small','',timings.join(' · ')))
      if(info.failed)box.append(node('p','warning','部分结果未通过校验，保留上次记录。'))
      if(expired(d.id))box.append(node('p','warning','上次检查已超过 5 分钟，请重新检查。'))
      if(info.error && !info.pending.includes('check'))box.append(node('p','warning',causes[info.error]??'检查失败，请稍后重试。'))
      if(d.schedules?.some(g=>g.stale) && !info.pending.includes('schedules'))box.append(node('p','warning','部分定时任务信息已过期或无法读取。'))
      el.append(box)
    }
    el.append(recheck(d.id))
  }
  const views = ['overview','tasks','schedules','devices','projects','records','activity']
  const firstTab = db => live || db.runs.some(r=>r.source==='monitor') || db.devices.some(d=>d.schedules) ? 'overview' :
    db.devices.some(d=>d.activity!==undefined) ? 'activity' : 'devices'
  let example=data.example, tab=firstTab(snapshot), selected='', project='', channel='', scheduler=''
  const {workQueue,workAdvice,projectRows}=window.Desk
  let workView='all', lastCheck=null
  const checkedKey='cueup.checked-replies.v1'
  const checked=new Set()
  let persistent=live
  function readChecks(){
    if(!persistent)return
    try{
      const stored=JSON.parse(localStorage.getItem(checkedKey)??'[]')
      checked.clear()
      if(Array.isArray(stored))for(const id of stored)if(typeof id==='string' && /^(?:cli|tg)-[a-f0-9]{32}$/.test(id))checked.add(id)
    }catch{persistent=false}
  }
  function saveChecks(){
    if(!persistent)return
    const ids=snapshot.runs.filter(r=>r.state==='review' && checked.has(r.id) &&
      (r.source==='desk' && /^cli-[a-f0-9]{32}$/.test(r.id) || r.source==='telegram' && /^tg-[a-f0-9]{32}$/.test(r.id))).map(r=>r.id)
    try{localStorage.setItem(checkedKey,JSON.stringify(ids))}catch{persistent=false}
  }
  readChecks()
  const isChecked=r=>r.state==='review' && checked.has(r.id)
  const workPill=r=>isChecked(r)?pill('已核对','checked'):pill(state[r.state],r.state)
  function breakdown(q){
    return [q.replies && q.replies+' 条待验收', q.other && q.other+' 条待跟进',
      q.monitors && q.monitors+' 项监测异常', q.outdated && q.outdated+' 项需刷新'].filter(Boolean).join(' · ') || '当前没有待关注记录'
  }
  function showWork(view='all',id='',scope=''){
    tab='projects'
    project=scope
    selected=id
    workView=view
    lastCheck=null
    render()
    if(id)$('detail').scrollIntoView({block:matchMedia('(max-width:850px)').matches?'start':'nearest'})
  }
  if(location.hash==='#attention'){tab='projects';workView='attention'}
  if(location.hash==='#migration')tab='schedules'
  if(location.hash==='#failures'){tab='schedules';$('condition').value='error'}
  const childWindow=/^#tasks~((?:dup-)?[a-f0-9]{16})~([a-f0-9]{16})$/.exec(location.hash)
  if(childWindow)tab='tasks'
  if(views.includes(location.hash.slice(1)))tab=location.hash.slice(1)
  const clock=db=>live ? Date.now() : Date.parse(db.capturedAt)
  const evidence = {
    process: '采集时看到了助手进程，未验证它是否正在执行任务。',
    listener: '采集时本机 Gateway 端口在监听。活动汇总单独检查。',
    cli: '采集时找到了可执行的命令，未向模型发送请求。',
    unknown: '此次没有可用的运行时证据。'
  }
  const links = { local: '本机', reachable: '可连接', unknown: '未确认' }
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
  function action(label,fn,primary=false){
    const b=node('button',primary?'action primary':'action',label)
    b.onclick=fn
    return b
  }
  function inspectDevice(id){
    tab='devices'
    selected=id
    render()
    $('list').querySelector('[aria-pressed=true]')?.focus({preventScroll:true})
    $('detail').scrollIntoView({block:'nearest'})
  }
  function actions(device,lines,refresh=false,copyLabel='复制摘要'){
    const bar=node('div','actions')
    if(live && refresh)bar.append(recheck(device))
    bar.append(action('查看设备',()=>inspectDevice(device)))
    const copy=action(copyLabel,async()=>{
      const text=lines.filter(Boolean).join('\n')
      try{
        await navigator.clipboard.writeText(text)
        copy.textContent='已复制'
        setTimeout(()=>{copy.textContent=copyLabel},2000)
      }catch{
        const box=bar.querySelector('textarea')??node('textarea','copyText')
        box.readOnly=true
        box.setAttribute('aria-label','手动复制摘要')
        box.value=text
        bar.append(box)
        box.focus()
        box.select()
        copy.textContent='请手动复制'
      }
    })
    copy.setAttribute('aria-live','polite')
    bar.append(copy)
    return bar
  }
  const isHome=d=>d.runtime==='Home Assistant'
  function icon(os,home=false) {
    const host = node('span', 'icon')
    const screen = node('span', os === 'macOS' ? 'screen' : os === 'Windows' ? 'screen panes' : 'screen term')
    if (os === 'Linux') screen.textContent = '>_'
    if(home){screen.className='house';screen.textContent=''}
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
      if (matchMedia('(max-width:850px)').matches) $('detail').scrollIntoView({block:'start'})
    }
    return b
  }
  function detailDevice(d, db) {
    const matches = filter(db,d.id)
    const el = $('detail')
    if(isHome(d)){
      const info=diagnostics.get(d.id)
      const message=d.check==='ha_web'?'已读取 Home Assistant 的网页应用清单。':
        info?.pending.includes('check')?'正在核对网页应用清单。':expired(d.id)?'等待重新检查网页。':
        info?.error?'':'未能确认网页应用。请核对局域网地址、服务端口和连接。'
      el.append(node('div','kicker','智能家居 · 只读'),node('h2','',d.name),
        pair('服务',d.runtime),pair('采集时状态',check[d.check]))
      if(!live)el.append(pair('采集时间',time(db.capturedAt)))
      diagnostic(el,d)
      el.append(node('p','explain',message+'未登录，也未检查实体或自动化的状态。'),
        node('small','','在 Home Assistant 中管理家居设备。CueUp 不向这台设备派单。'))
      return
    }
    el.append(node('div','kicker','设备详情'),node('h2','',d.name),
      pair('操作系统',d.os),pair('助手',d.runtime),pair('检查结果',check[d.check]))
    if(d.node){
      el.append(pair('设备职责',roles[d.node.role]),pair('CLI 版本',versionText(d)))
      if(d.node.versionAt)el.append(pair('版本核对时间',exact(d.node.versionAt)))
      if(d.node.role==='worker')el.append(pair('推理位置',computeLabels[d.node.compute]))
      if(d.node.role==='coordinator')el.append(node('small','','默认只负责观察与调度。本机插件需单独启用，现有计划仍由原应用执行。'))
    }
    if (d.sessions24h !== undefined) el.append(pair('24h 新会话',String(d.sessions24h)))
    diagnostic(el,d)
    el.append(node('p','explain',evidence[d.check]))
    if(d.activity===null && !pending(d.id).includes('activity'))el.append(node('p','warning','活动读取失败，目前没有可用记录。'))
    if(d.activity){
      el.append(node('div','kicker',d.activity.stale?'上次活动 · 已过期':'近 24 小时有活动的会话'))
      if(!d.activity.groups.length)el.append(node('small','','未发现会话更新'))
      for(const g of d.activity.groups){
        const b=node('button','jump',channels[g.channel]+' · '+g.count+' 个会话 →')
        b.onclick=()=>{tab='activity';channel='';selected=d.id+':'+g.channel;render()}
        el.append(b)
      }
    }
    if(d.schedules?.length){
      const total=d.schedules.reduce((n,g)=>n+(g.jobs?.length??0),0)
      const link=node('button','jump','查看定时任务 · '+total+' 条记录 →')
      link.onclick=()=>showSchedules('',d.id)
      el.append(link)
    }
    el.append(action('查看执行记录',()=>showRecords({device:d.id})))
    if (matches.length) {
      el.append(node('div','kicker','关联工作'))
      matches.forEach(r=>{
        const b = node('button','jump',r.title + '  →')
        b.onclick=()=>showWork('all',r.id)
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
    if(active.channel==='telegram'){
      const registered=db.runs.filter(r=>r.source==='telegram'&&r.device===d.id&&r.recordedAt)
      detail.append(pair('已登记任务',String(registered.length)))
      if(registered.length)detail.append(action('查看 Telegram 回执',()=>showRecords({device:d.id,kind:'receipt',source:'telegram'})))
      else detail.append(node('p','explain','尚未收到独立任务回执。会话更新不会自动生成任务。'))
    }
    const origin=active.channel==='telegram'?'仍在原 Telegram 对话中控制。':''
    const scope=d.runtime==='Hermes'?'会话可能跨多轮对话，未结束不代表忙碌。':'助手记录的状态不能代替交付验收。'
    detail.append(node('p','explain',origin+scope),node('small','','仅汇总数量、时间和状态，不显示正文、用户或会话标识。'))
    const jump=node('button','jump','查看设备 →')
    jump.onclick=()=>{tab='devices';selected=d.id;render()}
    detail.append(action('查看该入口记录',()=>showRecords({device:d.id,kind:'session',channel:active.channel})),jump)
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
  const pad=n=>String(n).padStart(2,'0')
  const hm=at=>new Date(at).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false})
  function moment(at,now){
    const day=x=>new Date(x).toDateString()
    const next=new Date(now)
    next.setDate(next.getDate()+1)
    if(day(at)===day(now))return '今天 '+hm(at)
    if(day(at)===day(next))return '明天 '+hm(at)
    return time(at)
  }
  function cadence(rate){
    if(rate==='once')return '单次任务'
    if(rate==='custom')return '自定义计划'
    const [kind,m,h,d,month,w,seconds]=rate.split(' ')
    if(kind==='every'){
      for(const [size,unit] of [[86400,'天'],[3600,'小时'],[60,'分钟'],[1,'秒']]){
        if(m%size===0)return '每 '+m/size+' '+unit
      }
    }
    if(!seconds && d==='*' && month==='*'){
      if(/^\d+$/.test(h) && /^\d+$/.test(m) && (w==='*' || /^[0-7](,[0-7])*$/.test(w))){
        const days=w==='*'?'每天':'每周'+w.split(',').map(n=>'日一二三四五六日'[n]).join('、')
        return days+' '+pad(h)+':'+pad(m)
      }
      if(w==='*'){
        if(h==='*' && /^\*\/\d+$/.test(m))return '每 '+m.slice(2)+' 分钟'
        if(h==='*' && /^\d+(,\d+)*$/.test(m))return '每小时第 '+m.replaceAll(',','、')+' 分'
        if(/^\*\/\d+$/.test(h) && /^\d+$/.test(m))return '每 '+h.slice(2)+' 小时 · 第 '+m+' 分'
      }
    }
    return 'Cron · '+rate.slice(5)
  }
  const failed=j=>!j.stale && j.mode==='enabled' && j.result==='error'
  const byNext=(a,b)=>(Date.parse(a.nextAt)||Infinity)-(Date.parse(b.nextAt)||Infinity)
  const byLast=(a,b)=>(Date.parse(b.lastAt)||0)-(Date.parse(a.lastAt)||0)
  function scheduleNotice(db,now){
    const missing=db.devices.flatMap(d=>(d.schedules??[])
      .filter(g=>g.stale || now-Date.parse(g.asOf)>300000)
      .map(g=>d.name+' · '+scheduleNames[g.source]))
    if(!missing.length)return
    $('notice').hidden=false
    $('notice').textContent=missing.join('、')+' 未更新。过期记录保留供核对，不计入当前统计。'
  }
  function renderAgenda(db,info,now,go,panel,left){
    const stats=info.schedules, available=stats.sources>stats.missing
    const metrics=$('metrics')
    metrics.replaceChildren()
    function metric(title,value,hint,action,warn=false){
      const b=node('button',warn?'metric warn':'metric')
      b.append(node('span','',title),node('strong','',value),node('small','',hint))
      b.onclick=action
      metrics.append(b)
    }
    metric('可达设备',info.expired?'—':info.reached+' / '+db.devices.length,'查看设备与助手',()=>go('devices'))
    const cached=scheduleRows(db,now)
    const coverage=available?(stats.sources-stats.missing)+' / '+stats.sources+' 个来源已更新':
      cached.length?'查看上次的 '+cached.length+' 条记录':stats.sources?'暂未读到计划':'尚未接入定时任务'
    metric('已启用计划',available?stats.enabled+' / '+stats.total:'—',coverage,()=>showSchedules(available?'enabled':''))
    metric('上次失败',available?stats.errors:'—',available?'已启用的定时任务 · 查看详情':'没有最新的定时记录',()=>showSchedules('error'),stats.errors>0)
    const queue=workQueue(db.runs,checked)
    metric('待关注工作',queue.attention.length,breakdown(queue),()=>showWork('attention'),queue.attention.length>0)
    if(!stats.sources)return
    scheduleNotice(db,now)
    const fresh=cached.filter(j=>!j.stale && j.mode==='enabled')
    const errors=fresh.filter(failed).sort(byLast)
    const upcoming=fresh.filter(j=>Date.parse(j.nextAt)>=now).sort(byNext)
    function entry(j,error){
      const row=node('button',error?'summary-row issue':'summary-row')
      const name=node('span','itemtitle')
      name.append(node('strong','',j.title),node('small','',j.deviceName+' · '+scheduleNames[j.source]))
      if(error){
        row.append(name,node('span','col',j.lastAt?moment(j.lastAt,now):'时间未知'),pill('上次失败 ›','failed'))
      }else{
        const slot=node('span','slot',moment(j.nextAt,now))
        if(j.source==='codex')slot.append(node('small','','预计'))
        row.append(slot,name,node('span','cadence',cadence(j.rate)))
      }
      row.onclick=()=>showSchedules(error?'error':'',j.device,j.source,j.title)
      return row
    }
    if(errors.length){
      const issues=panel('定时任务异常','查看 '+errors.length+' 条','schedules')
      issues.querySelector('.see').onclick=()=>showSchedules('error')
      issues.append(...errors.slice(0,3).map(j=>entry(j,true)))
      left.append(issues)
    }
    const agenda=panel('即将运行','全部计划','schedules')
    agenda.append(...upcoming.slice(0,5).map(j=>entry(j,false)))
    if(!upcoming.length)agenda.append(node('p','muted',available?'暂时没有可显示的下次运行时间。':'请刷新设备以获取最新计划。'))
    left.append(agenda)
  }
  function filterChoices(db){
    const devices=db.devices.filter(d=>d.schedules?.length)
    const select=$('machine'), value=select.value
    select.replaceChildren(new Option('全部设备',''),...devices.map(d=>{
      const total=d.schedules.reduce((n,g)=>n+(g.jobs?.length??0),0)
      return new Option(d.name+' · '+total,d.id)
    }))
    if(devices.some(d=>d.id===value))select.value=value
  }
  function renderOrigins(db,all){
    const groups=db.devices.flatMap(d=>d.schedules??[])
    const sources=[...new Set(groups.map(g=>g.source))]
    if(!sources.includes(scheduler))scheduler=''
    const origins=$('origins')
    origins.replaceChildren()
    origins.hidden=!sources.length
    for(const key of ['',...sources]){
      const eligible=groups.filter(g=>!key || g.source===key)
      const known=eligible.some(g=>!g.stale && clock(db)-Date.parse(g.asOf)<=300000)
      const total=known?all.filter(j=>!j.stale && (!key || j.source===key)).length:'—'
      const b=node('button','origin',key?scheduleNames[key]:'全部来源')
      b.append(node('span','',total))
      b.setAttribute('aria-pressed',String(scheduler===key))
      b.onclick=()=>{
        scheduler=key
        renderSchedules(db)
        origins.querySelector('[aria-pressed=true]').focus({preventScroll:true})
      }
      origins.append(b)
    }
  }
  function resetFilters(){
    disclosures.clear()
    scheduler=''
    for(const id of ['query','machine','condition'])$(id).value=''
    $('order').value='next'
  }
  function showSchedules(condition='',device='',origin='',title='',migration=false){
    handoffOpen=migration
    resetFilters()
    filterChoices(snapshot)
    $('condition').value=condition
    $('machine').value=device
    scheduler=origin
    $('query').value=title
    tab='schedules'
    render()
  }
  function jobStatus(j){
    if(j.stale)return pill('已过期','stale')
    if(j.mode==='paused')return pill('已暂停','quiet')
    if(j.mode==='complete')return pill('已完成','quiet')
    if(j.mode==='unknown')return pill('待核实','unknown')
    if(j.result==='error')return pill('上次失败','failed')
    if(j.result==='running')return pill('执行中','running')
    if(j.result==='skipped')return pill('上次跳过','waiting')
    return j.result==='ok'?pill('上次成功','current'):pill('已启用','local')
  }
  function failureDetail(j){
    const detail=node('div','failureDetail')
    const origin=scheduleNames[j.source]
    const reason=j.source==='launchd'?'macOS 报告服务上次退出状态非零。':
      origin+' 将最近一次运行记为失败。'
    const advice={
      hermes:'在该设备的 Hermes 定时任务记录中，按任务名和上次执行时间核对日志。',
      openclaw:'在该设备的 OpenClaw 中查看这项定时任务的运行历史，核对最近一次错误。',
      launchd:'在这台 Mac 上核对服务的退出状态和对应日志。',
      codex:'在 Codex 自动化中打开这项计划，核对最近一次运行记录。'
    }[j.source]
    const next=j.nextAt?time(j.nextAt):'来源未提供'
    const when=j.lastAt?time(j.lastAt):'来源未提供'
    const reasonBlock=node('div','')
    reasonBlock.append(node('strong','','判断依据'),node('p','',reason+'任务仍启用，具体报错留在来源设备。'))
    const nextBlock=node('div','')
    nextBlock.append(node('strong','','建议操作'),node('p','',advice))
    const foot=node('div','detailFoot')
    foot.append(node('small','','采集于 '+time(j.asOf)+(live?' · 刷新只检查状态，不重跑任务。':'')),
      actions(j.device,[j.title,j.deviceName+' · '+origin,reason,'上次执行 '+when,'下次计划 '+next,'采集于 '+time(j.asOf),advice],true))
    foot.append(action('在全部任务中查看',()=>bench.schedule(j)),action('在对话中排查',()=>bench.discuss(j)))
    detail.append(reasonBlock,nextBlock,foot)
    return detail
  }
  const disclosures=new Map()
  function addFailure(row,name,j,open,index){
    const key=JSON.stringify([j.device,j.source,j.title,j.rate,j.lastAt,index])
    const detail=failureDetail(j)
    detail.id='failure-'+index
    const button=node('button','toggleFailure')
    const badge=jobStatus(j)
    const arrow=node('span','chevron')
    arrow.setAttribute('aria-hidden','true')
    badge.append(arrow)
    button.append(badge)
    button.setAttribute('aria-controls',detail.id)
    function setOpen(value){
      detail.hidden=!value
      button.setAttribute('aria-expanded',String(value))
      button.setAttribute('aria-label',j.title+' · 上次失败 · '+(value?'收起详情':'展开详情'))
    }
    button.onclick=()=>{
      setOpen(detail.hidden)
      disclosures.set(key,!detail.hidden)
    }
    name.onclick=()=>button.click()
    setOpen(disclosures.get(key)??open)
    row.append(button,detail)
  }
  function renderSchedules(db){
    const now=clock(db), stats=scheduleSummary(db,now), all=scheduleRows(db,now)
    migrationBoard(window.Desk.teamRows(db,now))
    const available=stats.sources>stats.missing
    const unknown=stats.total-stats.enabled-stats.paused-stats.complete
    $('heading').textContent='定时任务'
    $('caption').textContent=available?'已启用 '+stats.enabled+' · 上次失败 '+stats.errors+' · 已暂停 '+stats.paused+' · 已完成 '+stats.complete+
      (unknown?' · 待核实 '+unknown:'')+'　/　'+(stats.sources-stats.missing)+' 个来源已更新':
      stats.sources?(live?'当前没有最新记录，请刷新设备。':'快照没有最新记录。'):'在私人清单中为设备开启定时任务采集。'
    $('count').replaceChildren(node('strong','',available?stats.total:'—'),node('span','','最新计划记录'))
    filterChoices(db)
    renderOrigins(db,all)
    scheduleNotice(db,now)
    const device=$('machine').value, source=scheduler, condition=$('condition').value
    const guide=$('failureGuide')
    const errorsOnly=condition==='error'
    guide.hidden=!errorsOnly
    if(errorsOnly){
      guide.replaceChildren(node('strong','','上次失败'),node('p','',
        '只统计仍启用、最近一次运行失败的定时任务。每项只计一次，暂停和过期记录不计入。'))
    }
    const query=$('query').value.trim().toLowerCase(), order=$('order').value
    const rows=all.filter(j=>{
      if((device && device!==j.device) || (source && source!==j.source) || !j.title.toLowerCase().includes(query))return false
      if(!condition)return true
      if(j.stale)return condition==='stale'
      if(condition==='error' || condition==='running')return j.mode==='enabled' && j.result===condition
      return j.mode===condition
    })
    rows.sort((a,b)=>Number(a.stale)-Number(b.stale) ||
      (order==='error'?Number(failed(b))-Number(failed(a)):0) ||
      (order==='last'?byLast(a,b):byNext(a,b)) || a.title.localeCompare(b.title,'zh-CN'))
    $('matches').textContent='显示 '+rows.length+' / '+all.length+' 条'+(all.some(j=>j.stale)?'（含过期记录）':'')
    $('clear').disabled=!(device || source || condition || query || order!=='next')
    const remaining=db.devices.filter(d=>!d.schedules?.length).map(d=>d.name)
    $('scheduleNote').textContent=(remaining.length?remaining.join('、')+' 未接入定时任务采集。':'')+
      '频率按来源规则显示，执行时间换算为浏览器当地时间。Codex 的下次时间按规则预计。未提供的时间显示为「—」。'
    const list=$('jobs')
    list.replaceChildren()
    if(!rows.length)list.append(node('p','empty',errorsOnly && !available?'暂无最新记录，无法判断上次运行结果。':
      errorsOnly && !stats.errors?'已更新的计划中没有上次失败的任务。':all.length?'没有符合筛选条件的任务。':'尚未收到定时任务。'))
    const initialFailure=errorsOnly && (rows.find(j=>j.title.toLowerCase()===query)??rows[0])
    let failureIndex=0
    for(const j of rows){
      const row=node('div','job'+(failed(j)?' problem':''))
      const name=node('span','itemtitle')
      name.append(node('strong','',j.title),node('small','',cadence(j.rate)))
      const host=node('button','itemtitle host')
      host.append(node('span','',j.deviceName),node('small','',scheduleNames[j.source]))
      host.onclick=()=>inspectDevice(j.device)
      const last=node('span','last',j.lastAt?moment(j.lastAt,now):'—')
      const next=node('span','next',j.nextAt?(j.source==='codex'?'预计 ':'')+moment(j.nextAt,now):'—')
      if(j.stale)name.append(node('small','','采集于 '+time(j.asOf)))
      else if(j.nextAt && Date.parse(j.nextAt)<now)next.append(node('small','','时间已过，待刷新'))
      row.append(name,host,last,next)
      if(failed(j))addFailure(row,name,j,j===initialFailure,failureIndex++)
      else row.append(jobStatus(j))
      list.append(row)
    }
  }
  $('query').oninput=()=>renderSchedules(snapshot)
  for(const id of ['machine','order'])$(id).onchange=()=>renderSchedules(snapshot)
  $('condition').onchange=()=>{disclosures.clear();render()}
  $('clear').onclick=()=>showSchedules()
  function versionText(d){
    const report=diagnostics.get(d.id)
    if(d.node?.version)return 'v'+d.node.version+(report?.versionFailed?' · 上次':'')
    return pending(d.id).includes('version')?'读取版本中…':'版本待核实'
  }
  function currentWork(row,now){
    const {d,running,signal,waiting,latest,enabled,role,failed}=row
    if(role==='service')return [row.expired?'待刷新':check[d.check],'仅检查网页','service']
    if(running.length)return [running[0].title,running.length+' 项执行中','active']
    if(signal)return [channels[signal.channel]+' 会话进行中','未提供任务名','active']
    if(waiting.length)return [waiting[0].project??waiting[0].title,'等回复 · 执行待确认','waiting']
    if(row.expired || expired(d.id))return ['待刷新','状态已过期','quiet']
    if(pending(d.id).includes('schedules') && !row.available)return ['正在读取计划','等待设备返回','quiet']
    if(role==='coordinator')return ['协调与观察',row.available?'本机已启用 '+enabled.length+' 项计划':'默认不接单','lead']
    if(d.link==='unknown')return ['连接未确认','查看设备详情','waiting']
    if(failed.length)return ['上次失败 '+failed.length+' 项',failed[0].title,'attention']
    if(row.stale)return ['部分信息过期','需重新检查','waiting']
    if(!row.available && !latest)return ['任务未接入',check[d.check],'quiet']
    return ['未见运行记录',latest?channels[latest.channel]+' · '+moment(latest.lastAt,now):check[d.check],'quiet']
  }
  function cell(title,note,cls=''){
    const el=node('span','crew-cell '+cls)
    el.append(node('strong','',title),node('small','',note))
    el.title=[title,note].filter(Boolean).join(' · ')
    return el
  }
  function teamDetails(row,now){
    const box=node('div','crew-detail')
    const {d,running,waiting,done,upcoming,failed}=row
    const item=(j,when)=>{
      const button=node('button','work-entry')
      button.append(node('span','',when),node('span','',j.title))
      button.onclick=()=>j.id?showWork('all',j.id,j.project??''):showSchedules('',d.id,j.source,j.title)
      return button
    }
    function group(label,entries,empty){
      const section=node('div','crew-group')
      section.append(node('strong','',label+' · '+entries.length))
      if(entries.length)section.append(...entries)
      else section.append(node('p','',empty))
      box.append(section)
    }
    group('正在执行与待跟进',[...running.map(j=>item(j,'执行中')),...waiting.map(j=>item(j,'等回复')),
      ...failed.map(j=>item(j,'上次失败'))],row.signal?'会话报告运行中，未提供任务名。':'没有可核实的运行记录。')
    group('今日成功的计划',done.map(j=>item(j,hm(j.successAt))),'暂无可核实的成功记录。')
    group('后续计划',upcoming.map(j=>item(j,moment(j.nextAt,now)+(j.source==='codex'?' 预计':''))),'没有可核实的下次运行时间。')
    const foot=node('div','crew-foot')
    foot.append(node('small','','今日按本机自然日统计成功的计划项，同项只列一次。来源时间为运行记录时间，未覆盖全部历史。'))
    const buttons=node('div','actions')
    buttons.append(action('设备详情',()=>inspectDevice(d.id)),action('执行记录',()=>showRecords({device:d.id})))
    if(d.schedules?.length)buttons.append(action('所有计划',()=>showSchedules('',d.id)))
    if(live)buttons.append(recheck(d.id))
    foot.append(buttons)
    box.append(foot)
    return box
  }
  function renderRouting(rows){
    const el=$('routing')
    el.replaceChildren()
    if(!planning || !live)return
    const controls=node('div','route-controls')
    controls.append(node('strong','','建议工作机'))
    const select=(label,items,value,fn)=>{
      const input=node('select')
      input.setAttribute('aria-label',label)
      for(const [key,name] of items)input.add(new Option(name,key))
      input.value=value
      input.onchange=()=>{fn(input.value);update()}
      controls.append(input)
    }
    select('选择主 Agent',[['','全部 Agent'],['Hermes','Hermes'],['OpenClaw','OpenClaw']],agentFilter,v=>agentFilter=v)
    const computeKnown=candidates.some(c=>c.compute && c.compute!=='unknown')
    if(!computeKnown)computeFilter=''
    else select('选择算力',[['','不限算力'],['lan','仅局域网算力'],['cloud','仅云端']],computeFilter,v=>computeFilter=v)
    const result=node('div','route-list')
    result.setAttribute('role','status')
    function update(){
      result.replaceChildren()
      const choices=candidates.filter(c=>(!computeFilter||c.compute===computeFilter) && (!agentFilter||c.runtime===agentFilter))
      for(const c of choices){
        const row=rows.find(r=>r.d.id===c.id && r.role==='worker')
        if(!row || expired(c.id) || row.expired)continue
        const b=node('button','route-choice')
        const info=[c.running && '有运行信号',c.waiting && c.waiting+' 项等回复',c.dueSoon && '15 分钟内有 '+c.dueSoon+' 项计划',c.partial && '信息不全'].filter(Boolean)
        b.append(node('strong','',row.d.name+' · '+row.d.runtime),node('small','',(computeKnown?computeLabels[c.compute]+' · ':'')+(info.join(' · ')||'未见排队或运行信号')))
        b.onclick=()=>inspectDevice(c.id)
        result.append(b)
      }
      if(!result.childElementCount)result.append(node('p','',computeFilter==='lan'?'没有已声明局域网算力且符合条件的工作机。不会改派到云端或本机。':'没有符合条件的工作机。请核对连接状态和派单授权。'))
    }
    update()
    const local=rows.filter(r=>r.role==='coordinator')
    const list=node('div','local-plans')
    for(const row of local){
      const b=node('button','see',row.d.name+' · '+(row.available?'查看本机 '+row.enabled.length+' 项已启用计划':'查看本机详情')+' →')
      b.onclick=()=>row.available?showSchedules('enabled',row.d.id):inspectDevice(row.d.id)
      list.append(b)
    }
    el.append(controls,result,node('p','','按已知运行负载、数据完整性和近期计划排序。派单需单独确认。实际设备能力与本地模型请查看「工作建议」。'),list)
    if(local.some(r=>r.enabled.length))list.append(action('迁移评估与交接清单',()=>{showSchedules('','','','',true);$('handoff').scrollIntoView({block:'nearest'})}))
  }
  function renderTeam(db,now,info){
    const board=$('team')
    const rows=window.Desk.teamRows(db,now)
    const lead=rows.find(r=>r.role==='coordinator')
    const workers=rows.filter(r=>r.role==='worker')
    const completed=rows.reduce((n,r)=>n+r.done.length,0)
    const current=rows.reduce((n,r)=>n+r.running.length,0)
    const parts=[lead && lead.d.name+' 负责调度',workers.length && workers.length+' 台工作机',current && current+' 项执行中',
      info.expired?'记录已过期':rows.some(r=>r.available)?'今日成功 '+completed+' 项计划':'',hm(db.capturedAt)+' 更新']
    $('caption').textContent=parts.filter(Boolean).join(' · ')
    $('mode').classList.toggle('live-team',live)
    if(live){
      const button=action(planning?'收起调度建议':'调度建议',()=>{planning=!planning;render();$('count').querySelector('button')?.focus({preventScroll:true})})
      button.setAttribute('aria-expanded',String(planning))
      button.setAttribute('aria-controls','routing')
      $('count').append(button)
    }
    renderRouting(rows)
    const header=node('div','crew-grid crew-head')
    for(const title of ['设备 / 职责','主 Agent / 版本','当前工作','今日成功','接下来',''])header.append(node('span','',title))
    board.replaceChildren(header)
    for(const row of rows){
      const {d,role,done,upcoming}=row
      const service=role==='service', next=upcoming[0]
      const b=node('button','crew-grid crew-row')
      const identity=node('span','crew-id')
      const status=row.expired||expired(d.id)?'待刷新':links[d.link]
      const statusClass=status==='待刷新'?'unknown':d.link
      identity.append(icon(d.os,service),cell(d.name,roles[role]+' · '+status,'crew-host '+statusClass))
      const agent=cell(d.runtime,service?'无 Agent':versionText(d),'crew-agent')
      const [title,note,kind]=currentWork(row,now)
      const currentCell=cell(title,note,'crew-now '+kind)
      const empty=service?'不适用':row.expired||row.stale?'待刷新':row.available?'暂无记录':'未接入'
      const success=done.length?cell(done.length+' 项'+(row.stale?' · 部分':''),done[0].title,'crew-done has-done'):
        cell(row.available && role==='coordinator'?'未上报':empty,'','crew-done quiet')
      const following=next?cell(moment(next.nextAt,now)+(next.source==='codex'?' 预计':''),next.title,'crew-next'):
        cell(row.available?'暂无时间':empty,'','crew-next quiet')
      const open=expanded===d.id && !service
      const arrow=node('span','crew-arrow',service?'›':open?'−':'+')
      arrow.setAttribute('aria-hidden','true')
      for(const [field,label] of [[currentCell,'当前'],[success,'今日成功'],[following,'接下来']])field.dataset.label=label
      b.append(identity,agent,currentCell,success,following,arrow)
      if(!service)b.setAttribute('aria-expanded',String(open))
      b.onclick=()=>{
        if(service)return inspectDevice(d.id)
        expanded=open?'':d.id
        render()
        $('team').querySelectorAll('.crew-row')[rows.indexOf(row)]?.focus({preventScroll:true})
      }
      board.append(b)
      if(open && !service)board.append(teamDetails(row,now))
    }
  }
  function renderOverview(db) {
    const home=$('home')
    const now=clock(db), info=window.Desk.overview(db,now)
    const device=id=>db.devices.find(d=>d.id===id)
    $('heading').textContent='团队总览'
    $('count').replaceChildren()
    renderTeam(db,now,info)
    const go=(view,id='',scope='')=>{
      if(view==='projects')return showWork('all',id,scope)
      selected=id
      project=scope
      channel=''
      tab=view
      render()
      if(id)$('detail').scrollIntoView({block:matchMedia('(max-width:850px)').matches?'start':'nearest'})
    }
    function panel(title,caption,view){
      const card=node('section','panel')
      const header=node('div','panel-heading')
      const jump=node('button','see',caption+' →')
      jump.onclick=()=>view==='schedules'?showSchedules():go(view)
      header.append(node('h2','',title),jump)
      card.append(header)
      return card
    }
    const left=node('div','stack'),right=node('div','stack')
    renderAgenda(db,info,now,go,panel,left)
    const projects=panel('项目监测','全部项目','projects')
    for(const p of info.projects){
      const heading=node('div','project-head')
      const status=p.total ? p.fresh+' / '+p.total+' 路有更新'+(p.missing?' · 缺 '+p.missing+' 组':'') : '数据待更新'
      heading.append(node('strong','',p.project),node('span','',status))
      projects.append(heading)
      for(const r of filter(db,'',p.project).filter(r=>r.source==='monitor')){
        const m=r.metrics
        const old=info.expired || r.state==='stale' || (m && live && Date.now()-Date.parse(m.asOf)>300000)
        const b=node('button','monitor-row')
        b.onclick=()=>go('projects',r.id,p.project)
        const title=node('span','itemtitle')
        title.append(node('strong','',r.title),node('small','',device(r.device).name+
          (m?.lastInputAt?' · 输入 '+time(m.lastInputAt):'')+failedSummary(m)))
        b.append(title,m?.buckets && !old?trend(m):node('span','col',m && !old?m.calls24h+' 次调用':'—'),
          old?pill('已过期','stale'):pill(state[r.state],r.state))
        projects.append(b)
      }
      if(p.total)projects.append(node('p','metric-note','24h · '+p.calls+' 次调用，'+p.failed+' 次失败'+(p.missing?' · 已排除缺失组':'')+' · 点开查看原因与明细'))
    }
    if(!info.projects.length)projects.append(node('p','muted','接入项目指标后，可以在这里查看输入更新和调用记录。'))
    const tasks=panel('任务与回执','查看记录','projects')
    const jobs=db.runs.filter(r=>r.source!=='monitor')
    for(const r of jobs.slice(0,5)){
      const b=node('button','summary-row')
      const title=node('span','itemtitle')
      title.append(node('strong','',r.project??'待归属'),node('small','',device(r.device).name+' · '+r.title))
      b.append(title,workPill(r))
      b.onclick=()=>go('projects',r.id,r.project)
      tasks.append(b)
    }
    if(!jobs.length)tasks.append(node('p','muted','暂无任务回执。通过管理机派单或在本机登记 Telegram 任务后，可在这里查看状态。'))
    left.append(projects)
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
    right.append(tasks,activity)
    home.replaceChildren(left,right)
  }
  function markChecked(r,value){
    if(r.state!=='review')return
    if(value)checked.add(r.id)
    else checked.delete(r.id)
    saveChecks()
    lastCheck=r.id
    selected=r.id
    render()
    if(tab==='tasks')return
    $('workFeedback').querySelector('button')?.focus({preventScroll:true})
    $('workFeedback').scrollIntoView({block:'nearest'})
  }
  function renderWorkFilters(queue){
    const bar=$('workViews')
    bar.replaceChildren()
    for(const [key,label] of [['all','全部工作'],['attention','待关注'],['reviewed','已核对']]){
      const b=node('button','origin',label)
      b.append(node('span','',queue[key].length))
      b.setAttribute('aria-pressed',String(workView===key))
      b.onclick=()=>{
        showWork(key,'',project)
        bar.querySelector('[aria-pressed=true]').focus({preventScroll:true})
      }
      bar.append(b)
    }
    $('workHint').textContent=workView==='reviewed'?'这里只记录你核对过的回复。核对标记不改变任务的验收状态。':
      workView==='attention'?'每条记录只计一次。包括待处理、待核实、待验收的任务，以及有延迟、未确认恢复、过期或缺失的项目监测。':
      '选中项目查看失败原因与下一步。同路后续已成功的历史失败不计入待关注。'
    const message=$('workFeedback')
    const r=queue.all.find(r=>r.id===lastCheck && r.state==='review')
    message.hidden=!r
    message.replaceChildren()
    if(r){
      const done=isChecked(r)
      message.append(node('span','',r.title+(done?' 已核对':' 已恢复到待关注')+
        (persistent?'。':'。标记仅在当前页面有效。')),
        action(done?'撤销':'重新标记',()=>markChecked(r,!done)))
    }
  }
  const failedLanes=m=>(m?.lanes??[]).filter(l=>l.failed)
  function failedSummary(m){
    if(!m?.failed24h)return ''
    const codes=failedLanes(m).map(l=>l.code)
    return ' · '+(codes.length?codes.join('、')+' · ':'')+m.failed24h+' 次失败'
  }
  function duration(e){
    if(!e.finishedAt)return e.state==='running'?'尚未结束':'未记录结束'
    const ms=Date.parse(e.finishedAt)-Date.parse(e.startedAt)
    return ms<1000?'不足 1 秒':Math.round(ms/1000)+' 秒'
  }
  const relativeTime=(start,at)=>exact(start).slice(0,-8)===exact(at).slice(0,-8)?exact(at).slice(-8):exact(at)
  const callTime=e=>exact(e.startedAt)+(e.finishedAt?' → '+relativeTime(e.startedAt,e.finishedAt):'')
  function monitorDetails(el,r,d){
    const m=r.metrics,stale=r.state==='stale'
    const summary=[],lanes=m?.lanes??[]
    const specific=lane=>showRecords({device:d.id,kind:'call',run:r.id,lane:lane.code})
    if(m)summary.push('近 24 小时 '+m.calls24h+' 次调用，'+m.failed24h+' 次失败。')
    if(m?.failed24h && !lanes.length){
      const note='来源只提供失败合计，未提供分路或具体原因。请在来源设备按失败时段核对调用记录。'
      el.append(node('p','explain',note))
      summary.push(note)
    }
    const failures=failedLanes(m).map(l=>({lane:l,...window.Desk.incident(l)}))
    failures.sort((a,b)=>Number(a.recovered)-Number(b.recovered) || Date.parse(b.last?.startedAt)-Date.parse(a.last?.startedAt))
    for(const {lane,last,successes,recovered,reason,instruction,next} of failures){
      const box=node('div','incident'+(recovered&&!stale?' resolved':''))
      const title=lane.code+' · '+lane.failed+' 次失败'
      const status=stale?'历史记录':recovered?'后续已成功':'恢复未确认'
      const head=node('div','incident-head')
      head.append(node('strong','',title),pill(status,stale?'stale':recovered?'recovered':'failed'))
      box.append(head)
      summary.push(title+' · '+status)
      const line=(text,cls='')=>{box.append(node('p',cls,text));summary.push(text)}
      if(last){
        line((lane.failed>1?'最近一次 · ':'')+reason,'cause')
        line(callTime(last)+' · '+duration(last)+' · 尝试 '+last.attempts+' 次','stamp')
        if(successes.length){
          const times=successes.slice(-3).reverse().map(e=>relativeTime(last.startedAt,e.startedAt))
          line('同路随后成功 '+successes.length+' 次 · '+times.join('、')+(successes.length>3?' 等':''),'proof')
        }
      }else line('近期明细没有覆盖失败的调用，原因和时间无法确认。')
      const latest=lane.events[0]
      if(last && latest && latest!==last && !['ok','failed'].includes(latest.state)){
        line('最近一次 · '+exact(latest.startedAt)+' · '+window.Desk.eventLabels[latest.state]+'（独立记录）','hint')
      }
      box.append(node('strong','','下一步'))
      line(stale?'先刷新监测，确认当前结果。':next)
      if(last)line(instruction,'hint')
      if(lane.events.length)box.append(action('查看 '+lane.code+' 记录',()=>specific(lane),true))
      el.append(box)
    }
    const advice=workAdvice(r)
    const bar=actions(d.id,[r.title,r.project+' · '+d.name,state[r.state],m && '采集于 '+exact(m.asOf),...summary,
      ...(!failures.length || r.state==='delayed'?advice??[]:[])],false,'复制排查摘要')
    if(live){
      const busy=pending(d.id).includes('projects')
      const refresh=action(busy?'监测刷新中…':'只刷新监测',()=>requestLive(d.id,true),true)
      refresh.disabled=busy
      bar.prepend(refresh)
    }
    el.append(bar)
    if(!lanes.length)return
    const table=$('laneBoard')
    table.hidden=false
    table.className='lanes'
    table.append(node('strong','',d.name+' · 近 24 小时分路明细'+(stale?'（已过期）':'')))
    for(const lane of lanes){
      const e=lane.events[0]
      const b=node('button','lane')
      const recovered=lane.failed && !stale && window.Desk.incident(lane).recovered
      const late=!lane.lastInputAt || Date.parse(m.asOf)-Date.parse(lane.lastInputAt)>m.windowMinutes*60000
      b.append(node('strong','',lane.code),node('span','',lane.calls+' 次调用 · '+lane.failed+' 失败'),
        node('span','',late?'输入延迟':e?window.Desk.eventLabels[e.state]:'暂无明细'),node('span','','›'))
      b.classList.toggle('warn',(!!lane.failed && !recovered)||late)
      b.classList.toggle('restored',!!recovered && !late)
      b.disabled=!lane.events.length
      b.onclick=()=>specific(lane)
      table.append(b)
    }
    table.append(node('small','','右侧显示最近记录或输入延迟。点选分路查看时间和结果。'))
    if(lanes.some(l=>l.events.some(e=>['ready','rejected'].includes(e.state))))table.append(node('small','','已就绪、已拒绝均按来源状态展示，单独列出，不计入调用成功或失败。'))
  }
  const recordKinds={call:'项目调用',job:'计划结果',receipt:'任务回执',session:'会话活动'}
  let recordFilter={}, recordLimit=60
  function showRecords(filters={}){
    recordFilter=filters
    recordLimit=60
    tab='records'
    render()
    $('records').scrollIntoView({block:'nearest'})
  }
  function renderRecords(db){
    const el=$('recordBoard'), f=recordFilter
    const names=new Map(db.devices.map(d=>[d.id,d.name]))
    const all=window.Desk.executionRows(db,clock(db))
    const entries=all.filter(row=>(!f.kind||row.kind===f.kind) && (!f.device||row.device===f.device) &&
      (!f.run||row.run?.id===f.run) && (!f.lane||row.lane?.code===f.lane) && (!f.bad||row.bad) &&
      (!f.channel||row.channel===f.channel)&&(!f.source||row.run?.source===f.source))
    $('heading').textContent='执行记录'
    $('caption').textContent='近 24 小时 · 按时间倒序，点开查看来源。会话更新和收到回执不代表任务成功。'
    $('count').replaceChildren(node('strong','',entries.length),node('span','','条可见记录'))
    const filters=node('div','record-filters')
    const select=(key,label,items)=>{
      const input=node('select')
      input.setAttribute('aria-label',label)
      input.add(new Option(label,''))
      for(const [id,name] of items)input.add(new Option(name,id))
      input.value=f[key]||''
      input.onchange=()=>{
        if(key!=='channel')delete f.channel
        if(key==='kind')delete f.source
        if(key==='device'||key==='kind'){delete f.run;delete f.lane}
        f[key]=input.value
        showRecords(f)
        el.querySelector('select[aria-label="'+label+'"]')?.focus({preventScroll:true})
      }
      filters.append(input)
    }
    select('device','全部设备',names)
    select('kind','全部类型',Object.entries(recordKinds))
    if(f.kind==='session')select('channel','全部入口',Object.entries(channels))
    if(f.kind==='receipt')select('source','全部回执入口',Object.entries(source).filter(([k])=>k!=='monitor'))
    const toggle=action('仅看失败或中断',()=>showRecords({...f,bad:!f.bad}))
    toggle.setAttribute('aria-pressed',String(!!f.bad))
    filters.append(toggle,action('重置筛选',()=>showRecords()))
    el.replaceChildren(filters)
    if(f.run){
      const r=db.runs.find(r=>r.id===f.run)
      const focus=node('div','record-context')
      focus.append(node('strong','',(r?.title??'项目')+' · '+f.lane))
      if(r)focus.append(action('返回项目详情',()=>showWork('all',r.id,r.project)))
      el.append(focus)
    }
    const list=node('section','records')
    list.setAttribute('aria-label','按时间排列的记录')
    for(const row of entries.slice(0,recordLimit)){
      const {event,kind,device,run,job,status,bad}=row
      const b=node('button','record')
      const timeLabel=kind==='call'?'开始':kind==='receipt'?'回执':kind==='job'?'运行记录':'会话更新'
      const detail=[row.origin]
      if(run?.bot)detail.push(bench.name(run))
      if(run?.source==='telegram'&&/^tg-[a-f0-9]{32}$/.test(run.id))detail.push('回执 '+run.id.slice(3,9))
      if(kind==='session')detail.push('会话信号')
      if(event){
        if(event.finishedAt)detail.push(relativeTime(event.startedAt,event.finishedAt)+' 结束')
        detail.push(duration(event),'尝试 '+event.attempts+' 次')
        if(bad)detail.push(window.Desk.failureReasons[event.reason??'unknown'][0])
        if(event.state==='rejected')detail.push('来源已拒绝，需在原机核对原因')
        if(event.state==='ready')detail.push('来源已就绪，未确认执行结果')
      }
      if(row.stale)detail.push('数据已过期')
      b.append(cell(exact(row.at),timeLabel,'record-time'),cell(names.get(device),recordKinds[kind],'record-source'),
        cell(row.title,detail.filter(Boolean).join(' · '),'record-info'),
        pill(status,bad?'failed':status==='成功'?'current':event?.state==='rejected'?'waiting':kind==='session'?'quiet':'local'),node('span','crew-arrow','›'))
      b.onclick=()=>{
        if(job)showSchedules('',device,job.source,job.title)
        else if(run)showWork('all',run.id,run.project)
        else{tab='activity';channel=row.channel;selected=device+':'+channel;render()}
        if(!run)$('heading').scrollIntoView({block:'nearest'})
      }
      list.append(b)
    }
    if(!entries.length)list.append(node('p','empty','当前筛选下没有可显示的记录。可重置筛选或刷新来源。'))
    el.append(list)
    if(entries.length>recordLimit)el.append(action('再显示 60 条',()=>{recordLimit+=60;renderRecords(db)}))
    const shown=db.runs.flatMap(r=>r.metrics?.lanes??[])
    const limited=shown.some(l=>l.events.length<l.calls)||db.devices.some(d=>d.activity?.limited || d.activity?.timeline && d.activity.timeline.reduce((n,g)=>n+g.count,0)<d.activity.groups.reduce((n,g)=>n+g.count,0))
    el.append(node('p','metric-note',(limited?'部分来源仅提供近期明细。':'')+
      '计划仅含来源保留的最近结果与上次成功，每项任务显示最新回执，会话按入口和时间汇总。各类记录可能来自同一任务，条数不能相加作为完成量。'))
  }
  let handoffOpen=location.hash==='#migration'
  const assessments=new Map()
  function migrationBoard(rows){
    const plans=rows.filter(r=>r.role==='coordinator').flatMap(r=>r.enabled)
    const panel=$('handoff')
    panel.hidden=!plans.length && !handoffOpen
    panel.replaceChildren()
    if(!plans.length){
      if(handoffOpen)panel.append(node('p','', '当前没有可评估的本机计划。请核对计划来源和采集时间。'))
      return
    }
    const title=node('button','handoff-toggle')
    title.append(node('strong','','迁移评估与交接清单 · '+plans.length+' 项本机计划'),
      node('span','',handoffOpen?'收起 −':'展开 +'))
    title.setAttribute('aria-expanded',String(handoffOpen))
    title.onclick=()=>{handoffOpen=!handoffOpen;render();panel.firstChild.focus({preventScroll:true})}
    panel.append(title)
    if(!handoffOpen)return
    panel.append(node('p','', '已保留所有原计划。仅对照依赖和交接步骤，不改动任何机器。勾选只在本页有效，可复制保存。'))
    const grid=node('div','handoff-grid')
    for(const job of plans){
      const {service,needs,steps}=window.Desk.migrationPlan(job)
      const key=JSON.stringify([job.device,job.source,job.title,job.rate,needs,plans.indexOf(job)])
      if(!assessments.has(key))assessments.set(key,{target:'',progress:new Map()})
      const state=assessments.get(key)
      const card=node('div','handoff-card')
      const label=scheduleNames[job.source]+' · '+cadence(job.rate)
      const next=job.nextAt?'下次'+(job.source==='codex'?'预计':'')+' '+time(job.nextAt):'下次时间未提供'
      const note=service?'优先核对同系统的工作机':job.needs?.includes('thread')?'建议保留对话入口，只交接执行步骤':'待核对执行环境'
      const dependency=needs.join(' · ')||'未报告依赖，需人工核对'
      card.append(node('small','',label),node('strong','',job.title),node('small','',next),node('p','',note),node('p','depends',dependency))
      const targets=candidates.map(c=>rows.find(r=>r.d.id===c.id && r.role==='worker' &&
        !expired(c.id) && !r.expired && !pending(c.id).includes('check') && (!service||r.d.os==='macOS'))).filter(Boolean)
      const choose=node('select')
      choose.setAttribute('aria-label',job.title+' 的评估目标')
      choose.add(new Option(targets.length?'选择评估目标':live?'暂无已授权且可达的候选机':'离线报告 · 待核对',''))
      for(const {d} of targets)choose.add(new Option(d.name+' · '+d.runtime,d.id))
      choose.disabled=!targets.length
      choose.value=targets.some(r=>r.d.id===state.target)?state.target:''
      choose.onchange=()=>{state.target=choose.value;listSteps()}
      const list=node('div','steps')
      const footer=node('div')
      card.append(choose,list,footer)
      function listSteps(){
        const target=choose.value
        if(!state.progress.has(target))state.progress.set(target,new Set())
        const marked=state.progress.get(target)
        const progress=node('strong')
        list.replaceChildren(progress)
        function update(){
          progress.textContent='已核对 '+marked.size+' / '+steps.length+' 项'
          const lines=[job.title,job.deviceName+' · '+label,next,'保留原计划 · 未切换',note,dependency,'评估目标 · '+(target?choose.selectedOptions[0].textContent:'待确定'),
            ...steps.map((s,i)=>(marked.has(i)?'[x] ':'[ ] ')+s)]
          footer.replaceChildren(actions(job.device,lines,false,'复制交接清单'))
        }
        steps.forEach((text,i)=>{
          const entry=node('label'),box=node('input')
          box.type='checkbox'
          box.checked=marked.has(i)
          box.onchange=()=>{if(box.checked)marked.add(i);else marked.delete(i);update()}
          entry.append(box,node('span','',text))
          list.append(entry)
        })
        update()
      }
      listSteps()
      grid.append(card)
    }
    panel.append(grid,node('p','','候选机仅通过连接与派单授权检查。工具、文件和结果回传仍须逐项确认。'))
  }
  function detailRun(r,d) {
    const el = $('detail')
    const monitor=r.source==='monitor', m=r.metrics, advice=workAdvice(r)
    const done=isChecked(r)
    el.append(node('div','kicker',(r.project??'待归属')+' · '+d.name),node('h2','',r.title))
    if(advice && !(monitor && m?.lanes && ['recovered','errors'].includes(r.state))){
      const box=node('div','advice')
      box.append(node('strong','',done?'已在本地核对':'为什么需要关注'),node('p','',done?'已从待关注中移除，原始回执保持不变。':advice[0]))
      if(!done){
        const receipt=r.source==='desk' && /^cli-[a-f0-9]{32}$/.test(r.id)
        const next=receipt && r.state==='review'?'在派单时的 Codex 对话或终端搜索回执号前六位「'+r.id.slice(4,10)+'」，对照要求核对回复。':advice[1]
        box.append(node('strong','','下一步'),node('p','',next))
      }
      el.append(box)
    }
    el.append(action('在全部任务中查看',()=>bench.task(r)))
    if(monitor){
      monitorDetails(el,r,d)
      if(m){
        const stats=node('div','monitor-stats')
        stats.append(pair('近 '+m.windowMinutes+' 分钟更新',m.fresh+' / '+m.total),
          pair('24h 调用',String(m.calls24h)),pair('其中失败',String(m.failed24h)),
          pair('最近输入',m.lastInputAt?time(m.lastInputAt):'暂无'),
          pair('最近结束',m.lastFinishedAt?time(m.lastFinishedAt):'暂无'),
          pair('采集时间',time(m.asOf)))
        el.append(stats)
      }
      if(m?.buckets)el.append(node('small','','近 24 小时调用 · 每 4 小时一组'),trend(m,true),
        node('small','','下方为时段开始时间，橙色表示该时段有失败。'))
    }else{
      el.append(pair('发起入口',source[r.source]),pair('任务状态',state[r.state]))
    }
    if(r.bot)el.append(pair('关联 Bot',bench.name(r)))
    if(!monitor && r.startedAt)el.append(pair('发起时间',exact(r.startedAt)),pair('回执时间',exact(r.recordedAt)))
    if(r.evidence)el.append(node('p','explain',r.evidence))
    if(monitor)return
    const bar=actions(d.id,[r.title,(r.project??'待归属')+' · '+d.name,
      source[r.source]+' · '+state[r.state],...(advice??[])])
    if(r.state==='review'){
      bar.prepend(action(done?'撤销核对':'标记已核对',()=>markChecked(r,!done),!done))
      el.append(node('small','',persistent?'仅在此浏览器记录核对标记，不会自动验收。':'核对标记仅在当前页面生效，不会自动验收。'))
    }
    el.append(bar)
  }
  function checkAge(){
    $('age').hidden=!live || !(Date.now()-Date.parse(snapshot.capturedAt)>300000 || snapshot.devices.some(d=>expired(d.id)))
  }
  const bench=window.CueWorkbench({
    childWindow, chat:live&&data.chat===true, problem:id=>causes[diagnostics.get(id)?.error],
    resync:()=>requestLive(),checkError:code=>Object.hasOwn(causes,code)?causes[code]:'',
    installed:live&&data.installed===true, restoreOffline:db=>{
      if(live)throw Error('live')
      const validated=display(db)
      bench.reset()
      snapshot=validated;example=false;tab='tasks'
      project=channel=selected=expanded=''
      recordFilter={};assessments.clear();handoffOpen=false
      checked.clear();lastCheck=null;workView='all'
      resetFilters()
    },
    live, node, icon, exact, hm, moment, cadence, markChecked, versionText, currentWork, expired, pending,
    getData:()=>({snapshot,example,tab,selected,expanded,candidates,guide,boardVersion,demoBoard:example&&!live?data.demoBoard:null,checks:diagnostics,checked,ready:!live||!!signature,now:clock(snapshot)}),
    render:()=>render(), device:inspectDevice, schedules:showSchedules, work:showWork, records:showRecords,
    tasks:()=>{tab='tasks';render()},refresh:id=>requestLive(id),advise:()=>{tab='overview';planning=true;render();$('routing').scrollIntoView({block:'nearest'})}
  })
  function render(){
    const before=document.body.dataset.view
    if(before==='tasks')bench.remember()
    paint()
    bench.update()
    if(before && before!==tab)window.scrollTo({top:0,behavior:'instant'})
  }
  function paint() {
    checkAge()
    if(live)progress()
    const db = {...snapshot,runs:projectRows(snapshot,clock(snapshot))}
    if (project!=='' && !db.runs.some(r=>r.project===project)) project=''
    const runs=filter(db,'',project), queue=workQueue(runs,checked)
    const stats = summary(db,runs), hardware = tab==='devices'
    for(const id of views)if(id!=='overview')$(id).setAttribute('aria-pressed',String(tab===id))
    const path=tab==='projects'&&workView==='attention'?'attention':tab==='schedules'&&handoffOpen?'migration':tab==='schedules'&&$('condition').value==='error'?'failures':tab
    if(live && !(boardLink()&&$('board').open) && (location.hash || tab!=='overview') && location.hash!=='#'+path)history.replaceState(history.state,'','#'+path)
    $('refresh').hidden=!live
    $('timer').hidden=!live
    $('notice').hidden=true
    $('channel').hidden=true
    $('mode').classList.remove('live-team')
    $('mode').textContent=example?'离线示例  /  虚构设备与任务':live?'我的设备  /  只读检查':'本地快照  /  采集时状态'
    $('heading').textContent=hardware?'设备概览':'项目进展'
    $('caption').textContent=hardware?'查看设备连接、助手和服务的检查结果。':db.runs.length?'沿着同一个项目，查看不同设备上的工作与交付。':'这份快照只包含设备检查结果。'
    $('workFilters').hidden=tab!=='projects'
    if(tab==='projects'){
      renderWorkFilters(queue)
      const metrics=runs.filter(r=>r.metrics && r.state!=='stale').map(r=>r.metrics)
      if(workView==='attention'){
        $('heading').textContent='待关注工作'
        $('caption').textContent=breakdown(queue)
      }else if(workView==='reviewed'){
        $('heading').textContent='已核对的回复'
        $('caption').textContent='可以随时撤销核对，将记录放回待关注。'
      }else if(metrics.length && runs.every(r=>r.source==='monitor' && r.project===runs[0].project)){
        const sum=k=>metrics.reduce((n,m)=>n+m[k],0)
        const coverage=metrics.length<runs.length?' · 部分数据缺失':''
        const recovered=metrics.flatMap(failedLanes).filter(l=>window.Desk.incident(l).recovered).reduce((n,l)=>n+l.failed,0)
        const outcome=recovered?'（'+(recovered===sum('failed24h')?'同路后续均已成功':recovered+' 条同路后续已成功')+'）':''
        $('caption').textContent=runs[0].project+' · '+sum('fresh')+' / '+sum('total')+' 路有更新 · 24h 共 '+sum('calls24h')+' 条调用，'+sum('failed24h')+' 条失败'+outcome+coverage
      }
    }
    $('date').textContent=example?'示例内容，与实际设备无关':(live?'最近更新 ':'采集于 ')+new Date(db.capturedAt).toLocaleString('zh-CN',{hour12:false})+(live?($('auto').checked?' · 页面可见时每分钟刷新':' · 手动刷新'):' · 离线报告')
    $('count').replaceChildren()
    if(hardware || db.runs.length){
      const reviewed=workView==='reviewed'
      const number=hardware?stats.reached+' / '+db.devices.length:reviewed?queue.reviewed.length:queue.attention.length
      $('count').append(node('strong','',number),node('span','',hardware?'采集时可达':reviewed?'已核对的回复':'需关注的记录'))
    }
    const scope=$('scope')
    scope.hidden=tab!=='projects'||!db.runs.length
    const choices = ['', ...stats.projects]
    if (db.runs.some(r=>r.project===null)) choices.push(null)
    scope.replaceChildren(...choices.map((v,i)=>new Option(i?(v??'待归属'):'全部项目',String(i))))
    scope.value=String(choices.indexOf(project))
    scope.onchange=()=>showWork(workView,'',choices[Number(scope.value)])
    const list=$('list'),detail=$('detail')
    list.replaceChildren();detail.replaceChildren()
    $('laneBoard').hidden=true
    $('laneBoard').replaceChildren()
    $('team').hidden=tab!=='overview'
    $('routing').hidden=tab!=='overview'||!planning||!live
    $('home').hidden=tab!=='overview'
    $('metrics').hidden=tab!=='overview'
    $('scheduleBoard').hidden=tab!=='schedules'
    $('recordBoard').hidden=tab!=='records'
    $('workspace').hidden=['overview','tasks','schedules','records'].includes(tab)
    $('workspace').classList.toggle('projects',tab==='projects')
    $('home').replaceChildren()
    if(tab==='tasks')return
    if(tab==='overview')return renderOverview(db)
    if(tab==='schedules')return renderSchedules(db)
    if(tab==='activity')return renderActivity(db)
    if(tab==='records')return renderRecords(db)
    const entries = hardware ? db.devices : queue[workView]
    if(!entries.length && workView!=='all'){
      const pending=workView==='attention'
      list.append(node('h2','blank',pending?'当前范围没有待关注工作':'还没有核对过的回复'),
        node('p','empty',pending?'收到需要核对的回复或监测异常时，会在这里显示。':'在待验收的记录中选择「标记已核对」。'))
      detail.append(node('h2','','其他工作'),action('查看全部工作',()=>showWork()))
      if(queue.reviewed.length)detail.append(action('查看已核对',()=>showWork('reviewed','',project)))
      return
    }
    if (!entries.length) {
      list.append(node('h2','blank','还没有项目记录'),node('p','empty',live?'助手活动与定时任务不会自动归入项目。':'请导入带项目和运行记录的快照。'))
      detail.append(node('h2','','如何归属项目'),node('p','explain','任务需要明确的项目标识。无法确认归属的会话会单独列出。'))
      return
    }
    const active = entries.find(d=>d.id===selected) || entries[0]
    selected=active.id
    const findDevice = r=>db.devices.find(d=>d.id===r.device)
    if (hardware) {
      entries.forEach(d=>list.append(buttonRow(d.id,d.name,isHome(d)?d.runtime+' · 只读':d.os+' · '+d.runtime,
        connection(d),pill(expired(d.id)?'待刷新':links[d.link],d.link),icon(d.os,isHome(d)))))
      detailDevice(active,db)
    } else {
      entries.forEach(r=>{
        const col=r.metrics && r.state!=='stale' ? r.metrics.fresh+' / '+r.metrics.total+' 更新' : source[r.source]
        list.append(buttonRow(r.id,r.title,(r.project??'待归属')+' · '+findDevice(r).name+failedSummary(r.metrics),col,workPill(r),icon(findDevice(r).os)))
      })
      detailRun(active,findDevice(active))
    }
  }
  $('overview').onclick=()=>{tab='overview';selected='';render()}
  $('devices').onclick=()=>{tab='devices';selected='';render()}
  $('activity').onclick=()=>{tab='activity';selected='';channel='';render()}
  $('channel').onchange=()=>{channel=$('channel').value;selected='';render()}
  $('projects').onclick=()=>showWork()
  $('records').onclick=()=>showRecords()
  $('schedules').onclick=()=>showSchedules()
  function progress(){
    const busy=snapshot.devices.filter(d=>pending(d.id).length)
    const checks=busy.filter(d=>pending(d.id).includes('check'))
    const button=$('refresh')
    button.disabled=sending || checks.length>0
    button.textContent=checks.length?'检查中…':'刷新全部'
    const label=$('progress')
    label.hidden=!busy.length
    if(!busy.length)return
    const detail=busy.length===1?busy[0].name+' 的'+pending(busy[0].id).map(k=>parts[k]).join('、'):
      busy.length+' 台设备的数据'
    const text=checks.length?'正在检查 '+(checks.length===1?checks[0].name:checks.length+' 台设备'):
      '正在后台更新 '+detail
    if(label.textContent!==text)label.textContent=text
  }
  // Only POST starts work. Poll the local snapshot while checks are pending.
  let poll, revision=0, signature=''
  async function requestLive(target=null,projectsOnly=false){
    const refresh=target!==null
    if(!live || sending || (!refresh && document.hidden))return
    if(refresh && target && pending(target).includes(projectsOnly?'projects':'check'))return
    clearTimeout(poll)
    const ticket=++revision
    const headers={'X-CueUp':refresh?'refresh':'status'}
    if(refresh){
      sending=true
      if(target)headers['X-CueUp-Device']=target
      if(projectsOnly)headers['X-CueUp-Part']='projects'
      $('error').hidden=true
      progress()
    }
    let delay=5000
    try {
      const response=await fetch('/api/live',{method:refresh?'POST':'GET',headers,redirect:'error',signal:AbortSignal.timeout(4000)})
      if(!response.ok)throw Error('status')
      const result=await response.json()
      if(ticket!==revision)return
      $('journalError').hidden=true
      const next=JSON.stringify(result)
      if(signature!==next){
        const db=display(result.snapshot)
        diagnostics=new Map(result.checks.map(info=>[info.id,info]))
        candidates=result.candidates??[]
        guide=result.guide||null
        boardVersion=result.boardVersion
        snapshot=db
        signature=next
        sending=false
        render()
      }
      const active=result.checks.filter(c=>c.pending.length)
      if(active.length)delay=active.some(c=>c.pending.includes('check'))?(refresh?40:85):220
    }catch{
      if(ticket!==revision)return
      if(refresh){
        $('error').hidden=false
        $('error').textContent='刷新未完成，仍显示上次的检查结果。请确认 CueUp 服务正在运行。'
      }else $('journalError').hidden=false
      delay=1500
    }finally{
      if(ticket===revision){
        sending=false
        progress()
        if(!document.hidden)poll=setTimeout(()=>requestLive(),delay)
      }
    }
  }
  $('refresh').onclick=()=>requestLive('')
  if(live){
    window.addEventListener('hashchange',()=>{
      const target=location.hash.slice(1)
      if(boardLink()&&!document.querySelector('dialog[open]'))bench.openThread(boardLink())
      else if(target==='board'&&!document.querySelector('dialog[open]'))$('openBoard').click()
      else if(target==='balance'&&!document.querySelector('dialog[open]'))bench.showBalance()
      else if(target==='inbox'&&!document.querySelector('dialog[open]'))$('inbox').click()
      else if(target==='attention')showWork('attention')
      else if(target==='migration')showSchedules('','','','',true)
      else if(target==='failures')showSchedules('error')
      else if(views.includes(target))$(target).click()
      else if(!target)$('overview').click()
    })
    window.addEventListener('storage',event=>{
      if(event.key===bench.storageKey)bench.sync()
      if(event.key===checkedKey || event.key===null){readChecks();lastCheck=null;render()}
    })
    let minute=Math.floor(Date.now()/60000)
    setInterval(()=>{
      if(document.hidden)return
      const wasHidden=$('age').hidden
      checkAge()
      const nextMinute=Math.floor(Date.now()/60000)
      if((wasHidden!==$('age').hidden || minute!==nextMinute) && ['overview','tasks','schedules','projects','records'].includes(tab))render()
      minute=nextMinute
    },5000)
    document.addEventListener('visibilitychange',()=>requestLive())
    requestLive()
    let timer
    $('auto').onchange=()=>{
      clearInterval(timer)
      if($('auto').checked)timer=setInterval(()=>{
        if(!document.hidden)$('refresh').click()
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
      snapshot=display(JSON.parse(await file.text()))
      bench.reset()
      example=false
      tab=firstTab(snapshot)
      project=channel=selected=expanded=''
      recordFilter={};assessments.clear();handoffOpen=false
      checked.clear()
      lastCheck=null
      workView='all'
      $('error').hidden=true
      resetFilters()
      render()
    } catch {
      $('error').hidden=false
      $('error').textContent='导入失败。请检查快照格式和 512 KiB 大小限制。原有数据已保留。'
    } finally {event.target.value=''}
  }
  render()
  if(openInboxOnLoad)$('inbox').click()
  if(live&&openThreadOnLoad)bench.openThread(openThreadOnLoad)
  else if(live&&balanceOnLoad)bench.showBalance()
  else if(openBoardOnLoad&&!$('openBoard').hidden)$('openBoard').click()
})()
