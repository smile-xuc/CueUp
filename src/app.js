;(() => {
  'use strict'
  const $ = id => document.getElementById(id)
  const { validate, summary, filter, state, source, check } = window.Desk
  const data = JSON.parse($('data').textContent)
  const live = data.live === true && location.protocol === 'http:'
  $('pick').hidden = live
  $('snap').textContent = live ? '我的设备' : '本地快照'
  let snapshot = data.snapshot && validate(data.snapshot)
  let demo = !snapshot, tab = demo ? 'projects' : 'devices', selected = '', project = ''
  const sample = validate(data.sample)
  const evidence = {
    process: '采集时看到了助手进程，未验证它是否正在执行任务。',
    listener: '采集时本机 Gateway 端口在监听，未进行身份验证或会话查询。',
    cli: '采集时找到了可执行的命令，未向模型发送请求。',
    unknown: '此次没有可用的运行时证据。'
  }
  const links = { local: '本机', reachable: '可连接', unknown: '未确认' }
  const nameOf = d => d.name + ' · ' + d.runtime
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
    if (matches.length) {
      el.append(node('div','kicker','关联工作'))
      matches.forEach(r=>{
        const b = node('button','jump',r.title + '  →')
        b.onclick=()=>{ tab='projects';project='';selected=r.id;render() }
        el.append(b)
      })
    } else el.append(node('small','','未提供任务记录，无法判断是否空闲。'))
  }
  function detailRun(r,d) {
    const el = $('detail')
    el.append(node('div','kicker','工作详情'),node('h2','',r.title),
      pair('项目',r.project ?? '待归属'),pair('发起入口',source[r.source]),pair('进度',state[r.state]),
      node('p','explain',r.evidence || '暂未收到交付证据。'),
      node('small','',r.source==='telegram'?'单机直控，请在原 Telegram 对话继续。':'本页仅查看记录，不会发起操作。'))
    const b = node('button','jump',nameOf(d)+'  →')
    b.onclick=()=>{tab='devices';selected=d.id;render()}
    el.append(b)
  }
  function render() {
    const db = demo ? sample : snapshot
    const stats = summary(db, filter(db,'', project)), hardware = tab==='devices'
    $('snap').disabled=!snapshot
    for (const [id,on] of Object.entries({demo,snap:!demo,devices:hardware,projects:!hardware})) $(id).setAttribute('aria-pressed',String(on))
    $('refresh').hidden=!live||demo
    $('mode').textContent=demo?'演示数据  /  虚构设备与任务':live?'我的设备  /  只读检查':'本地快照  /  采集时状态'
    $('heading').textContent=hardware?'设备概览':'项目进展'
    $('caption').textContent=hardware?'查看每台电脑的连接情况和助手状态。':db.runs.length?'沿着同一个项目，查看不同设备上的工作与交付。':'这份快照只包含设备检查结果。'
    $('date').textContent=demo?'示例内容，与实际设备无关':'采集于 '+new Date(db.capturedAt).toLocaleString('zh-CN',{hour12:false})+(live?' · 手动刷新':' · 离线报告')
    $('count').replaceChildren()
    if (hardware || db.runs.length) $('count').append(node('strong','',hardware?stats.reached+' / '+db.devices.length:String(stats.pending)),node('span','',hardware?'采集时可达':'需关注的记录'))
    const scope=$('scope')
    scope.hidden=hardware||!db.runs.length
    const choices = ['', ...stats.projects]
    if (db.runs.some(r=>r.project===null)) choices.push(null)
    scope.replaceChildren(...choices.map((v,i)=>new Option(i?(v??'待归属'):'全部项目',String(i))))
    scope.value=String(choices.indexOf(project))
    scope.onchange=()=> {project=choices[Number(scope.value)];selected='';render()}
    const list=$('list'),detail=$('detail')
    list.replaceChildren();detail.replaceChildren()
    const entries = hardware ? db.devices : filter(db,'',project)
    if (!entries.length) {
      list.append(node('h2','blank','还没有项目记录'),node('p','empty',live?'当前只采集设备状态。切换到演示数据可以查看跨设备任务。':'导入带项目和运行记录的快照，或切换到演示数据体验项目视图。'))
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
      entries.forEach(r=>list.append(buttonRow(r.id,r.title,(r.project??'待归属')+' · '+findDevice(r).name,source[r.source],pill(state[r.state],r.state),icon(findDevice(r).os))))
      detailRun(active,findDevice(active))
    }
  }
  function switchMode(value) {
    demo=value;tab=demo?'projects':'devices';project='';selected='';$('error').hidden=true;render()
  }
  $('devices').onclick=()=>{tab='devices';selected='';render()}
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
        signal:AbortSignal.timeout(18000)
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
