// The shell has no execution transport. It only sees the validated snapshot and
// builds a human-readable handoff for the existing, confirmation-gated CLI.
;window.CueWorkbench=function(env){
  'use strict'
  const {live,node,exact,hm,moment,versionText,currentWork,expired,pending,getData,render}=env
  const $=id=>document.getElementById(id)
  const D=window.Desk
  const icons={
    mic:'M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0zM5 11v1a7 7 0 0 0 14 0v-1M12 19v3M9 22h6',
    send:'M12 20V4m-7 7 7-7 7 7',stop:'M6 6h12v12H6z',
    mention:'M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0V8m0 4v2a2.5 2.5 0 0 0 5 0v-2a9 9 0 1 0-4.5 7.8',
    tasks:'M3 4h18v16H3zM9 4v16M12 9h6m-6 4h4',
    pin:'M9 3h6l-1 7 4 4v1H6v-1l4-4zM12 15v6',
    split:'M3 4h18v16H3zM12 4v16',
    swap:'M4 8h15l-4-4m5 12H5l4 4',
    group:'M3 6h7l2 2h9v11H3zM8 13h8',
    back:'M20 12H4m6 6-6-6 6-6',
    overview:'M9 4H4v6h5zM20 4h-6v6h6zM9 14H4v6h5zM20 14h-6v6h6z',
    inbox:'M3 13 6.5 5h11L21 13v6H3zM3 13h5l1.5 2.5h5L16 13h5',
    projects:'M3 6q0-2 2-2h5l2 3h7q2 0 2 2v9q0 2-2 2H5q-2 0-2-2zM3 10h18',
    records:'M3 5v5h5M3 10a9 9 0 1 1 2 8M12 7v5l3 2',
    activity:'M20 11a8 8 0 0 1-8 8 10 10 0 0 1-4-1l-5 2 1.6-4A8.5 8.5 0 1 1 20 11ZM8 11h.1m3.8 0h.1m3.7 0h.1',
    schedules:'M4 8V6q0-2 2-2h12q2 0 2 2v12q0 2-2 2H6q-2 0-2-2zM4 9h16M8 2v4m8-4v4M8 13h2m4 0h2M8 16h2',
    devices:'M3 6q0-2 2-2h14q2 0 2 2v9q0 2-2 2H5q-2 0-2-2zM8 21h8m-4-4v4',
    tree:'M9 3h6v5H9zM4 16h6v5H4zM14 16h6v5h-6zM12 8v4M7 16v-4h10v4',
    menu:'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2zM9 4v16',
    close:'M6 6l12 12M18 6 6 18', plus:'M12 5v14M5 12h14',next:'m9 6 6 6-6 6',
    search:'M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0ZM15 15l5 5',
    down:'m6 9 6 6 6-6', max:'M9 4H4v5M4 15v5h5m6 0h5v-5M20 9V4h-5',
    table:'M4 6h1m4 0h11M4 12h1m4 0h11M4 18h1m4 0h11',
    bot:'M12 4v4m-1-5h2M3 12q0-4 5-4h8q5 0 5 4v4q0 4-5 4H8q-5 0-5-4zM9 13v2m6-2v2M1 13v2m22-2v2',
    pulse:'M2 12h5l3-8 4 16 3-8h5',done:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM8 12l3 3 5-6',
    arrow:'M4 12h16m-6-6 6 6-6 6',pencil:'m4 16 12-12q1-1 2 0l2 2q1 1 0 2L8 20l-5 1zM14 6l4 4',
    clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v5l3 2',copy:'M8 8h12v13H8zM4 16H3V3h12v1',
    house:'M3 11l9-8 9 8v9h-6v-6H9v6H3z', check:'m5 12 4 4 10-10',
    bolt:'M14 2 4 14h7l-1 8 10-12h-7z'
  }
  // Only constants and closed palette indices enter SVG. Labels always use textContent.
  function art(body,view='0 0 24 24',cls='glyph'){
    const el=node('span',cls)
    el.setAttribute('aria-hidden','true')
    el.innerHTML='<svg viewBox="'+view+'" xmlns="http://www.w3.org/2000/svg">'+body+'</svg>'
    return el
  }
  function glyph(key){return art('<path d="'+icons[key]+'" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>')}
  function logo(){
    const mark=$('cueLogo').cloneNode(true)
    mark.removeAttribute('id')
    return mark
  }
  const colors=['#116b56','#b16b1a','#47806c','#48699d','#99584a','#b54623','#658547','#46605b']
  const shapes=[
    'M5 30V20a15 15 0 0 1 30 0v10q0 8-6 4l-4-3q-5 8-10 0l-4 3q-6 4-6-4',
    'M17 5q3-6 6 0l4 8 8 1q6 1 2 6l-6 6 1 8q1 6-5 3l-7-4-7 4q-6 3-5-3l1-8-6-6q-4-5 2-6l8-1z',
    'M4 11q0-9 7-4l5 4h8l5-4q7-5 7 4v13q0 11-16 11T4 24z',
    'M5 21Q5 10 16 10h8q11 0 11 11v4q0 10-12 10h-6Q5 35 5 25zM18 12V6a4 4 0 1 1 4 0v6zM2 18h4v10H2zm32 0h4v10h-4z',
    'M20 37Q1 25 3 14 6 1 17 7l3 3 3-3Q34 1 37 14q2 11-17 23',
    'M4 22 16 6q4-5 8 0l12 16q5 11-9 12H13Q-1 33 4 22',
    'M20 8C11-2 2 10 8 18-2 27 10 39 20 32c10 7 22-5 12-14C38 10 29-2 20 8',
    'M3 18q0-5 4-7L16 5q4-3 8 0l9 6q4 2 4 7v5q0 5-4 7l-9 6q-4 3-8 0l-9-6q-4-2-4-7z'
  ]
  function face(i){
    return art('<path fill="'+colors[i]+'" d="'+shapes[i]+'"/><g fill="white"><rect x="13" y="17" width="4.6" height="9" rx="2.3"/><rect x="22.4" y="17" width="4.6" height="9" rx="2.3"/></g>','0 0 40 40','mascot')
  }
  function machine(d){
    const el=env.icon(d.os,d.runtime==='Home Assistant')
    el.classList.add('machine-art')
    return el
  }
  function button(label,icon,fn,cls=''){
    const el=node('button',cls)
    el.type='button'
    if(icon)el.append(glyph(icon))
    if(label)el.append(node('span','',label))
    el.onclick=fn
    return el
  }
  function tool(label,icon,fn,cls=''){
    const b=button('',icon,fn,cls)
    b.setAttribute('aria-label',label)
    b.title=label
    return b
  }
  function label(title,sub){
    const el=node('span','brief')
    el.append(node('strong','',title),node('small','',sub))
    el.title=[title,sub].join(' · ')
    return el
  }
  const storageKey='cueup.roles.v1'
  let profiles=[],memory=false,all=[],db,now,candidates,queue,mode='map',scale=1,drawer=null
  let expandedDevice=''
  function readLocal(){
    if(!live)return
    try{
      const data=JSON.parse(localStorage.getItem(storageKey)||'[]')
      if(!Array.isArray(data) || data.length>156)throw Error()
      profiles=data.filter(entry=>{
        try{
          D.validateBot(entry.bot)
          return typeof entry.device==='string' && /^[a-z0-9_-]{1,36}$/.test(entry.device) &&
            Object.keys(entry).every(k=>['device','bot','watch'].includes(k)) &&
            (entry.watch===undefined||typeof entry.watch==='string' && /^[a-z0-9_-]{1,36}$/.test(entry.watch))
        }catch{return false}
      })
    }catch{memory=true}
  }
  function saveLocal(){
    if(live && !memory){
      try{localStorage.setItem(storageKey,JSON.stringify(profiles))}catch{memory=true}
    }
  }
  readLocal()
  const profileFor=id=>profiles.filter(p=>p.device===id).map(p=>p.bot)
  function watchFor(b){
    const watch=profiles.find(p=>p.device===b.device&&p.bot.id===b.id)?.watch
    if(!watch)return null
    return D.projectRows(db,now).find(t=>t.id===watch && t.device===b.device && t.source==='monitor')
  }
  const byID=id=>all.find(r=>r.d.id===id)
  const botBy=(id,key)=>byID(id)?.bots.find(b=>b.id===key)
  const stale=r=>r.expired || (live && expired(r.d.id))
  const online=r=>!stale(r) && r.d.link!=='unknown'
  const canAssign=(r,b)=>!stale(r) && !pending(r.d.id).includes('check') && D.canPrepare(r,b,candidates)
  const eventName=r=>botBy(r.device,r.bot)?.name??r.bot
  const labelFor=r=>pending(r.d.id).includes('check')?'检查中':stale(r)?'待刷新':r.d.link==='local'?'本机':online(r)?'在线':'未确认'
  const dot=r=>node('span','led '+(online(r)?'on':''))
  let toasting
  function toast(text){
    const el=$('toast')
    el.textContent=text;el.hidden=false;clearTimeout(toasting)
    toasting=setTimeout(()=>{el.hidden=true},3100)
  }

  const nav=window.CueNavigation
  function navItem({id,title,sub,icon=id}){
    const row=button('',icon,null)
    row.id=id
    row.append(label(title,sub))
    row.setAttribute('aria-label',title)
    row.setAttribute('aria-description',sub)
    if(id==='tasks'){
      const updates=node('small')
      updates.id='taskUpdates';updates.hidden=true
      row.lastChild.append(updates)
    }
    if(id==='inbox'){
      const count=node('span')
      count.id='inboxCount';count.hidden=true
      row.append(count)
    }
    if(['sideBoard','showGuide','addBot'].includes(id))row.setAttribute('aria-haspopup','dialog')
    return row
  }
  $('primaryNav').append(...nav.primary.map(navItem))
  for(const group of nav.groups){
    $('workspaceNav').append(node('h3','',group.title),...group.items.map(navItem))
  }
  const more=$('cueTools'),back=$('toolsBack')
  more.append(glyph('overview'),label('更多工具','计划、记录和设备'),glyph('next'))
  back.prepend(glyph('back'))
  $('sideTeam').querySelector('summary').append(glyph('down'))
  function toolsPage(show,focus=true){
    $('workspaceNav').hidden=!show
    $('sideHome').hidden=show
    if(focus)(show?back:more).focus({preventScroll:true})
  }
  more.onclick=()=>toolsPage(true)
  back.onclick=()=>toolsPage(false)
  $('cueViews').addEventListener('click',()=>toolsPage(false,false))
  function buildSide(){
    const area=$('fleet')
    const next=node('div')
    const active=area.contains(document.activeElement)?document.activeElement.dataset.ref:null
    $('fleetCount').textContent=String(all.length)
    $('sideBoard').hidden=!board.available()
    for(const r of all){
      const {d,bots}=r,open=bots.length&&expandedDevice===d.id
      const row=node('div','fleet-item')
      const link=button(d.name,'',()=>{
        expandedDevice=bots.length?d.id:''
        buildSide()
        openDetail(d.id)
      },'fleet-link')
      link.dataset.ref=d.id
      link.title=[d.name,d.runtime,labelFor(r)].join(' · ')
      identify(link,d.id)
      link.prepend(dot(r))
      if(r.role==='coordinator')link.append(node('small','','本机'))
      row.append(link)
      if(bots.length){
        const toggle=tool((open?'收起助手 · ':'展开助手 · ')+d.name,open?'down':'next',()=>{
          expandedDevice=open?'':d.id
          buildSide()
          markSelection()
        },'fold')
        toggle.dataset.ref='fold:'+d.id
        toggle.setAttribute('aria-expanded',String(!!open));row.append(toggle)
      }
      next.append(row)
      if(open)for(const b of bots){
        const it=button(b.name,'',()=>openDetail(d.id,b.id),'fleet-bot')
        it.dataset.ref=d.id+':'+b.id
        identify(it,d.id,b.id)
        it.prepend(face(b.avatar));it.title=b.role+' · '+b.backend
        if(D.botRuns(db,b).some(run=>run.state==='review' && !getData().checked.has(run.id)))it.append(node('i','waiting-dot'))
        next.append(it)
      }
    }
    area.replaceChildren(next)
    if(active)Array.from(next.querySelectorAll('button')).find(b=>b.dataset.ref===active)?.focus({preventScroll:true})
    $('inboxCount').textContent=String(queue.length)
    $('inboxCount').hidden=!queue.length
    $('inbox').setAttribute('aria-label',queue.length?'收件箱，'+queue.length+' 项':'收件箱')
  }
  const queueItems=()=>[...board.reviewItems(),...tasks.buckets().all.map(t=>({title:t.title,sub:[t.d.name,t.bot,t.label].filter(Boolean).join(' · '),
    bad:t.status==='attention',action:()=>tasks.open(t.id)}))]
  function renderSummary(){
    const stats=$('mapStats')
    stats.replaceChildren()
    const bots=all.flatMap(r=>r.bots)
    function number(icon,desc,value,fn,cls){
      const el=button('',icon,fn,'stat '+cls)
      el.append(node('span','',desc),node('strong','',String(value)))
      stats.append(el)
    }
    number('devices',live?'在线设备':'可达设备',all.filter(online).length+' / '+all.length,()=>$('devices').click(),'green')
    number('bot','关联 Bot',bots.length,()=>roster(),'blue')
    number('pulse','执行中',all.reduce((n,r)=>n+r.running.length,0),()=>showJobs('running'),'teal')
    number('done','今日成功',all.some(r=>r.available)?all.reduce((n,r)=>n+r.done.length,0):'—',()=>showJobs('done'),'mint')
    number('inbox','收件箱',queue.length,()=>showInbox(),'amber')
    const feed=button('工作动态','menu',()=>isDocked()?closePanel():showFeed(),'feed-toggle')
    feed.setAttribute('aria-controls','dock')
    stats.append(feed)
    markSelection()
    const strip=$('nextStrip')
    strip.replaceChildren()
    const upcoming=all.flatMap(r=>r.upcoming).sort((a,b)=>Date.parse(a.nextAt)-Date.parse(b.nextAt))
    const next=node('div','next-title')
    next.append(glyph('clock'),node('strong','','即将运行'))
    strip.append(next)
    for(const j of upcoming.slice(0,3)){
      const b=button('','',()=>env.schedules('',j.device,j.source,j.title),'future')
      b.append(node('span','future-hour',moment(j.nextAt,now)),label(j.title,j.deviceName+(j.source==='codex'?' · 预计':'')))
      strip.append(b)
    }
    if(!upcoming.length)strip.append(node('small','',all.some(r=>r.stale)?'等待刷新计划':'暂无已知的后续计划'))
    strip.append(tool('所有定时任务','arrow',()=>$('schedules').click()))
  }
  function gateway(lead){
    const el=$('gateway')
    const hub=button('','',()=>lead?focusNode(lead.d.id):$('devices').click(),'hub')
    if(lead)identify(hub,lead.d.id)
    const badge=node('span','hub-badge','主网关')
    badge.prepend(glyph('tree'))
    const name=lead?.d.name||'CueUp'
    const visual=node('span','hub-visual')
    visual.append(logo())
    const sub=lead?lead.d.runtime+' '+versionText(lead.d):'本地调度'
    hub.append(badge,visual,node('strong','',name),node('small','',sub))
    if(lead){
      const label=node('span','hub-state',labelFor(lead)+' · 总调度')
      label.prepend(dot(lead))
      hub.append(label)
    }
    el.replaceChildren(hub)
  }
  function botStatus(r,b){
    const watch=watchFor(b)
    if(watch)return [D.state[watch.state],['errors','delayed'].includes(watch.state)?'due':watch.state==='stale'?'quiet':'idle','监测 · '+watch.title]
    if(b.engine!=='native')return ['仅登记','quiet','尚未验证 '+b.backend+' 适配器']
    if(stale(r))return ['待刷新','quiet','刷新设备后核对状态']
    if(!online(r))return ['未确认','quiet','暂未确认设备连接']
    const runs=D.botRuns(db,b)
    const waiting=runs.find(t=>['running','waiting','unknown'].includes(t.state) || t.state==='review'&&!getData().checked.has(t.id))
    if(waiting)return [D.state[waiting.state],waiting.state==='running'?'active':'due',waiting.project||waiting.title]
    if(b.id!=='main')return [r.role==='observer'?'仅观察':'已关联','quiet',b.role+' · '+b.backend]
    if(r.running.length && r.bots.length===1)return ['执行中','active',r.running[0].title]
    if(r.role==='observer')return ['仅观察','quiet',r.d.check==='cli'?'已检测到命令行工具':'暂无执行授权']
    if(r.bots.length>1)return ['主助手','idle',b.role+' · '+b.backend]
    const next=r.upcoming[0]
    if(r.waiting.length)return ['等回复','due',r.waiting[0].title]
    if(r.failed.length)return ['待处理','due',r.failed[0].title]
    if(r.signal)return ['会话活动','active',D.channels[r.signal.channel]+' · 任务未确认']
    const latest=r.latest
    const note=next?'下次 '+moment(next.nextAt,now)+'  '+next.title:latest?D.channels[latest.channel]+' · '+moment(latest.lastAt,now):'暂无运行记录'
    return [r.available||latest?'未见运行':'已关联','quiet',note]
  }
  function branch(r,bots){
    const {d}=r
    const row=node('div','branch')
    const device=button('','',()=>focusNode(d.id),'device-card map-node')
    identify(device,d.id)
    const version=d.runtime+' '+versionText(d)
    const info=label(d.name,version)
    const hint=info.firstChild
    hint.append(dot(r))
    const bad=window.CueDialogueModel.issues({items:tasks.items()},d.id)
    const issue=bad.find(t=>t.run?.metrics?.failed24h)||bad[0]
    const liveTask=online(r)&&r.running[0]
    const text=!online(r)?labelFor(r):liveTask?'执行中 · '+liveTask.title:issue?issue.label+' · '+issue.title:
      r.role==='service'?'网页可达 · 只读':r.role==='observer'?'仅观察':r.upcoming[0]?'下次 '+moment(r.upcoming[0].nextAt,now)+' · '+r.upcoming[0].title:currentWork(r,now)[0]
    info.append(node('small','node-work'+(issue&&online(r)&&!liveTask?' is-issue':''),text))
    device.append(machine(d),info)
    if(r.available){
      const completed=node('span','task-count','今日 '+r.done.length)
      completed.title='今日成功的计划 · '+r.done.length
      device.append(completed)
    }
    device.title=[d.name,labelFor(r),version,r.available?'成功计划 '+r.done.length:''].join(' · ')
    if(!online(r))device.classList.add('unverified')
    const stack=node('div','bot-stack')
    if(r.role==='service'){
      const entry=button('','',()=>openDetail(d.id),'bot-card service-card map-node')
      identify(entry,d.id)
      const emblem=node('span','home-symbol')
      emblem.append(glyph('house'))
      entry.append(emblem,label(d.runtime,online(r)?'网页可达 · 未读取实体':'网页状态'+labelFor(r)),node('span','tag quiet','只读'))
      stack.append(entry)
    }
    for(const b of bots){
      const btn=button('','',()=>focusNode(d.id,b.id),'bot-card map-node')
      identify(btn,d.id,b.id)
      const [status,cls,note]=botStatus(r,b)
      const title=label(b.name,note)
      btn.append(face(b.avatar),title,node('span','tag '+cls,status))
      btn.title=d.name+' / '+b.name+' · '+status+'\n'+note
      stack.append(btn)
    }
    const group=node('div','device-group')
    group.append(device)
    if(issue&&online(r)){
      const alert=button('查看原因','next',()=>{
        if(wide.matches)openDetail(d.id)
        dialogue.inspect(issue)
      },'node-issue')
      alert.setAttribute('aria-label','查看原因 · '+issue.title)
      group.append(alert)
    }
    row.append(group,stack)
    return row
  }
  let frame
  function redraw(){
    cancelAnimationFrame(frame)
    frame=requestAnimationFrame(()=>{
      const board=$('graph'),svg=$('wires')
      svg.replaceChildren()
      if(!board.offsetWidth || compact.matches)return
      const offset=board.getBoundingClientRect()
      const ratio=offset.width/board.offsetWidth
      const anchor=(el,start)=>{
        const rect=el.getBoundingClientRect()
        return [((start?rect.right:rect.left)-offset.left)/ratio,(rect.y+rect.height/2-offset.top)/ratio]
      }
      function symbol(type,attrs){
        const e=document.createElementNS('http://www.w3.org/2000/svg',type)
        for(const [k,v] of Object.entries(attrs))e.setAttribute(k,v)
        svg.append(e)
      }
      function connect(src,targets,primary){
        if(!targets.length)return
        const [x,y]=anchor(src,true)
        const color=primary?'#84aa9b':'#b0c3b9'
        const point=(x,y)=>symbol('circle',{cx:x,cy:y,r:3.2,fill:'#fff',stroke:color,'stroke-width':1.7})
        for(const dst of targets){
          const [u,v]=anchor(dst,false),mid=(x+u)/2,dy=Math.sign(v-y),rad=Math.min(14,Math.abs(v-y)/2,(u-x)/3)
          const path='M'+x+' '+y+'H'+(mid-rad)+' Q'+mid+' '+y+' '+mid+' '+(y+dy*rad)+' V'+(v-dy*rad)+' Q'+mid+' '+v+' '+(mid+rad)+' '+v+' H'+u
          symbol('path',{d:path,fill:'none',stroke:color,'stroke-width':1.6})
          point(u,v)
        }
        point(x,y)
      }
      connect($('gateway').firstChild,[...board.querySelectorAll('.device-card')],true)
      for(const branch of board.querySelectorAll('.branch'))connect(branch.querySelector('.device-card'),[...branch.querySelectorAll('.bot-card')],false)
    })
  }
  function map(){
    const q=$('findBot').value.trim().toLowerCase()
    const match=(...parts)=>parts.join(' ').toLowerCase().includes(q)
    const lead=all.find(r=>r.role==='coordinator')
    const rootMatch=lead && match(lead.d.name,lead.d.runtime)
    gateway(lead)
    const rows=$('branches')
    rows.replaceChildren()
    for(const r of all){
      if(r===lead)continue
      const bots=r.bots.filter(b=>match(b.name,b.role,b.backend))
      if(!rootMatch && !match(r.d.name,r.d.runtime,r.d.os) && !bots.length)continue
      rows.append(branch(r,!rootMatch && !match(r.d.name,r.d.runtime,r.d.os)?bots:r.bots))
    }
    if(!rows.childElementCount){
      const blank=node('div','blank-map')
      blank.append(glyph('devices'),node('strong','',q?'没有匹配的设备或 Bot':'等待接入局域网设备'))
      if(q)blank.append(button('清除搜索','',()=>{$('findBot').value='';map()},'action'))
      else blank.append(node('small','','请在本机设备清单中配置工作机。'))
      rows.append(blank)
    }
    markSelection()
    redraw()
  }
  const compact=matchMedia('(max-width:760px)')
  new ResizeObserver(redraw).observe($('graph'))
  compact.addEventListener('change',redraw)
  function zoom(n){
    scale=Math.max(.55,Math.min(1.55,n))
    $('graph').style.zoom=scale
    $('zoomReset').textContent=Math.round(scale*100)+'%'
    $('zoomIn').disabled=scale>=1.55
    $('zoomOut').disabled=scale<=.55
    redraw()
  }
  $('zoomIn').onclick=()=>zoom(scale+.1)
  $('zoomOut').onclick=()=>zoom(scale-.1)
  $('zoomReset').onclick=()=>zoom(1)
  $('fitGraph').onclick=()=>{
    const v=$('graphViewport')
    zoom(1)
    zoom(Math.min(1,v.clientWidth/$('graph').scrollWidth,v.clientHeight/$('graph').scrollHeight))
  }
  const view=$('graphViewport')
  let drag
  view.onpointerdown=e=>{
    if(e.target.closest('button') || e.button!==0 || e.pointerType==='touch')return
    view.setPointerCapture(e.pointerId)
    drag=[e.clientX+view.scrollLeft,e.clientY+view.scrollTop]
  }
  view.onpointermove=e=>{if(drag){view.scrollLeft=drag[0]-e.clientX;view.scrollTop=drag[1]-e.clientY}}
  view.onlostpointercapture=()=>{drag=null}

  function popup(el,title,icon,close){
    const heading=node('div','dialog-bar')
    const h=node('h2','',title)
    h.id=el===$('editor')?'editTitle':el.id+'Title'
    heading.append(glyph(icon),h,tool('关闭','close',close))
    const body=node('div','dialog-body')
    el.replaceChildren(heading,body)
    if(el===$('dock'))el.hidden=false
    else if(!el.open)el.showModal()
    return body
  }
  // One inspector at a time. On a wide canvas the map remains interactive.
  const wide=matchMedia('(min-width:1160px)')
  const dock=$('dock'),modal=$('panel')
  const isDocked=()=>!dock.hidden
  const onMap=()=>getData().tab==='overview'&&mode==='map'
  const pane=()=>isDocked()?dock:modal
  let selection=null,returnPoint=null,entered=false
  function identify(el,id,key){
    el.dataset.device=id
    if(key)el.dataset.bot=key
  }
  function markSelection(){
    const focus=dialogue.scope()
    if(drawer===showInbox)$('inbox').setAttribute('aria-current','true')
    else $('inbox').removeAttribute('aria-current')
    for(const el of document.querySelectorAll('button[data-device]')){
      const match=focus.id===el.dataset.device
      el.classList.toggle('in-path',match && !el.dataset.bot && !!focus.bot)
      if(match&&focus.bot===el.dataset.bot)el.setAttribute('aria-current','true')
      else el.removeAttribute('aria-current')
    }
    const toggle=$('mapStats').querySelector('.feed-toggle')
    if(toggle){
      toggle.setAttribute('aria-expanded',String(isDocked()))
      toggle.lastChild.textContent=isDocked()?'收起详情':'工作动态'
    }
  }
  function closePanel(){
    drawer=null
    selection=null
    dock.hidden=true
    dock.replaceChildren()
    if(modal.open)modal.close()
    markSelection()
  }
  function panel(title,icon,target=null){
    const split=wide.matches&&onMap()
    const root=split?dock:modal
    if(!split)dock.hidden=true
    selection=target
    const body=popup(root,title,icon,closePanel)
    if(split&&drawer!==showFeed){
      root.firstChild.prepend(tool('返回工作动态','back',showFeed,'back'))
    }
    markSelection()
    return body
  }
  function jump(fn){
    const restore=onMap()?{
      open:drawer,scroll:pane().lastChild?.scrollTop||0,
      x:view.scrollLeft,y:view.scrollTop,page:window.scrollY
    }:null
    closePanel()
    fn()
    if(restore && getData().tab!=='overview'){
      returnPoint=restore
      $('returnMap').hidden=false
    }
  }
  $('returnMap').prepend(glyph('back'))
  $('returnMap').onclick=()=>{
    const point=returnPoint
    mode='map'
    $('overview').click()
    if(point){
      if(point.open)point.open()
      else closePanel()
      if(drawer)pane().lastChild.scrollTop=point.scroll
      view.scrollTo(point.x,point.y)
      window.scrollTo(0,point.page)
    }
  }
  function updatePane(mapView){
    if(getData().tab==='overview')returnPoint=null
    if(!mapView&&isDocked())closePanel()
    if(!mapView)entered=false
    if(mapView&&!entered){
      entered=true
      if(wide.matches&&!drawer)return showFeed()
    }
    if(!drawer||editor.open||(!modal.open&&!isDocked()))return
    const body=pane().lastChild
    const y=body.scrollTop
    const at=body.contains(document.activeElement)?Array.from(body.querySelectorAll('button')).indexOf(document.activeElement):-1
    drawer()
    if(!drawer)return
    const next=pane().lastChild
    next.scrollTop=y
    if(at>=0)next.querySelectorAll('button')[at]?.focus({preventScroll:true})
  }
  wide.addEventListener('change',()=>{
    if(onMap()&&drawer){
      const reopen=drawer
      closePanel()
      // A window resize must not force a modal over a smaller screen.
      if(wide.matches)reopen()
    }else if(wide.matches&&onMap()&&entered)showFeed()
  })
  function rowLink(title,sub,fn,icon='next'){
    const b=button('','',fn,'row-link')
    b.append(label(title,sub),glyph(icon))
    return b
  }
  function section(el,text){
    el.append(node('h3','',text))
  }
  function showJobs(type){
    drawer=()=>showJobs(type)
    const body=panel(type==='running'?'正在执行':'今日成功的计划',type==='running'?'pulse':'done')
    const rows=jobs(type)
    body.append(node('p','help',type==='running'?'仅显示有运行证据的工作。会话更新不单独计入。':'按本机自然日统计，每项计划最多计一次。部分来源只提供最近一次结果。'))
    if(!rows.length)body.append(node('p','empty-msg','当前没有可确认的记录。'))
    for(const item of rows)body.append(jobLink(item))
  }
  function attentionLink(item){
    const row=rowLink(item.title,item.sub,()=>jump(item.action))
    row.prepend(node('i',item.bad?'alert-dot':'waiting-dot'))
    return row
  }
  function jobs(type){
    return all.flatMap(r=>r[type].map(j=>({d:r.d,j})))
  }
  function jobLink({d,j}){
    return rowLink(j.title,[d.name,j.successAt&&hm(j.successAt),j.bot&&eventName(j)].filter(Boolean).join(' · '),
      ()=>jump(()=>j.id?env.work('all',j.id,j.project):env.schedules('',d.id,j.source,j.title)))
  }
  function showFeed(){
    drawer=showFeed
    const body=panel('工作动态','pulse')
    body.classList.add('feed')
    function group(title,rows,limit,open,link,empty){
      const heading=button(title,'',open,'feed-heading')
      heading.append(node('span','',String(rows.length)),glyph('next'))
      body.append(heading)
      if(!rows.length)body.append(node('p','help',empty))
      for(const item of rows.slice(0,limit))body.append(link(item))
      if(rows.length>limit)body.append(button('查看全部 '+rows.length+' 项','',open,'more'))
    }
    const staleData=all.some(stale)
    group('收件箱',queue,4,showInbox,attentionLink,staleData?'有设备待刷新':'暂无待处理事项')
    group('执行中',jobs('running'),3,()=>showJobs('running'),jobLink,staleData?'有设备待刷新':'暂无已确认的运行')
  }
  let inboxFilter='all'
  function showInbox(){
    drawer=showInbox
    const buckets=tasks.buckets()
    const review=board.reviewItems()
    const body=panel('工作收件箱','inbox')
    const filters=node('div','inbox-filters')
    for(const [key,name] of Object.entries({all:'全部',unread:'未读',need:'需回应',later:'暂缓'})){
      const tab=button(name+' '+(buckets[key].length+(['all','need'].includes(key)?review.length:0)),'',()=>{inboxFilter=key;showInbox()})
      tab.setAttribute('aria-pressed',String(inboxFilter===key))
      filters.append(tab)
    }
    body.append(filters)
    const rows=buckets[inboxFilter]
    const showReview=review.length&&['all','need'].includes(inboxFilter)
    if(showReview)for(const item of review)body.append(rowLink(item.title,item.sub,item.action))
    if(!rows.length&&!showReview)body.append(node('p','empty-msg',inboxFilter==='later'?'没有暂缓的提醒。':'这里暂时没有工作。'))
    for(const t of rows){
      const r=tasks.notice(t)
      const box=node('div','inbox-row')
      const reason=r.until?'提醒于 '+exact(r.until):r.remind?'提醒已到':t.label
      const open=rowLink(t.title,[t.d.name,reason].join(' · '),()=>jump(()=>tasks.open(t.id)))
      open.prepend(node('i',r.unread?'unread':'read'))
      const actions=node('div','inbox-options')
      if(!r.until)actions.append(button(r.unread?'标为已读':'标为未读','',()=>tasks.read(t,!r.unread)))
      actions.append(button(r.until?'立即唤醒':'暂缓','clock',()=>tasks.defer(t)))
      box.append(open,actions)
      body.append(box)
    }
    if(buckets.unread.length)body.append(button('全部标为已读','check',tasks.readAll,'action'))
    body.append(node('p','help','需回应包括异常和待验收。已读只清除未读标记。'),
      rowLink('查看已核对的回复','可撤销本地核对标记',()=>jump(()=>env.work('reviewed')),'records'))
  }
  function roster(){
    drawer=roster
    const body=panel('关联 Bot','bot')
    body.append(button('添加 Bot','plus',()=>editBot(),'launch'))
    for(const r of all.filter(r=>r.bots.length)){
      section(body,r.d.name)
      for(const b of r.bots)body.append(botLink(r,b))
    }
  }
  function botLink(r,b){
    const l=rowLink(b.name,b.backend+' · '+b.role+' · '+botStatus(r,b)[0],()=>openDetail(r.d.id,b.id))
    l.prepend(face(b.avatar));return l
  }
  function focusNode(id,key){
    const focused=dialogue.scope()
    if(focused.id===id&&focused.bot===key&&!focused.task)return $('toChat').click()
    dialogue.select({id,bot:key})
    if(wide.matches)openDetail(id,key)
    else if(key)$('toChat').click()
  }
  function openDetail(id,key){
    const r=byID(id),b=botBy(id,key)
    if(!r||(key&&!b))return closePanel()
    const changed=selection?.id!==id||selection?.key!==key
    if(changed)dialogue.select({id,bot:key})
    drawer=()=>openDetail(id,key)
    const {d}=r,service=r.role==='service',lead=r.role==='coordinator'
    const el=panel(b?'Bot 详情':lead?'主网关':service?'服务详情':'设备详情',b?'bot':lead?'tree':service?'house':'devices',{id,key})
    if(changed&&isDocked())$('graph').querySelector('[aria-current]')?.scrollIntoView({block:'nearest',inline:'nearest'})
    const identity=node('div','identity')
    identity.append(b?face(b.avatar):machine(d),label(b?.name||d.name,b?b.role+' · '+b.backend:d.os+' · '+d.runtime+(service?'':' '+versionText(d))))
    if(b && (!b.configured || b.id==='main'))identity.append(tool('编辑 Bot','pencil',()=>editBot(id,b),'action'))
    else identity.append(node('span','tag '+(online(r)?'idle':'quiet'),labelFor(r)))
    el.append(identity)
    const info=node('div','commands')
    if(b){
      el.append(rowLink(d.name,labelFor(r)+' · '+d.runtime+' '+versionText(d),()=>openDetail(id),'devices'))
      const eligible=canAssign(r,b)||(!live&&getData().example&&r.role==='worker'&&b.engine==='native'&&online(r))
      if(eligible)info.append(button('新建任务','plus',()=>compose(b),'launch'))
      if(board.available()&&(b.configured||b.id==='main'))info.append(button('协作留言','activity',()=>board.open(id+':'+key),'action'))
      info.append(button('设备记录','records',()=>jump(()=>env.records({device:id})),'action'))
      el.append(info)
      const message=b.engine!=='native'?'已登记后端偏好，尚未验证此设备的对应 CLI。不会改派给主 Agent。':
        r.role==='observer'?'这台设备只用于观察，尚未开放派单。':
        !live?'离线模式只用于浏览与预览。':
        !eligible?'设备或主 Agent 暂不可用，请刷新后核对。':
        r.bots.length>1?'多个 Bot 共享本机的 '+d.runtime+'，按分工和回执区分。没有独立账号或独立权限。':'代表这台设备的主助手。派单前仍需在管理机确认。'
      el.append(node('p','help',message))
      const watch=watchFor(b)
      if(watch)el.append(rowLink('关联监测 · '+watch.title,watch.project+' · '+D.state[watch.state],()=>jump(()=>env.work('all',watch.id,watch.project)),'pulse'))
      section(el,'Bot 回执')
      const runs=D.botRuns(db,b)
      if(!runs.length)el.append(node('p','empty-msg','暂无带此 Bot 标识的回执。设备的其他工作列在下方。'))
      for(const t of runs)el.append(rowLink(t.project||t.title,[D.state[t.state],t.recordedAt&&exact(t.recordedAt)].filter(Boolean).join(' · '),()=>jump(()=>env.work('all',t.id,t.project))))
      if(b.local){
        el.append(button(b.id==='main'?'恢复默认资料':'解除本地关联','',()=>{
          const confirm=node('div','confirm')
          confirm.append(node('p','help','仅清除此浏览器中的 Bot 资料，保留原机配置与历史回执。'),
            button('确认','check',()=>{
              profiles=profiles.filter(p=>p.device!==id || p.bot.id!==b.id)
              saveLocal();drawer=null;render();openDetail(id);toast('本地 Bot 资料已更新')
            },'action'),button('取消','',()=>openDetail(id,key),'action'))
          el.querySelector('.unlink').replaceWith(confirm)
        },'unlink'))
      }
    }else{
      if(live){
        const f=button(pending(id).length?'刷新中…':'刷新此设备','pulse',()=>env.refresh(id),'action')
        f.disabled=!!pending(id).length;info.append(f)
      }
      info.append(button('检查详情','devices',()=>jump(()=>env.device(id)),'action'))
      if(!lead&&!service)info.prepend(button('添加 Bot','plus',()=>editBot(id),'launch'))
      if(live&&!service)el.append(guidance.summary(d))
      if(lead)info.prepend(button('调度建议','tree',()=>jump(()=>{mode='list';env.advise()}),'launch'))
      el.append(info)
      if(service){
        el.append(node('p','help','仅检查网页服务，不读取实体、不接收任务。'))
        return
      }
      if(lead){
        el.append(node('p','help','负责汇总、分配与验收。已有本机计划继续运行，不自动接手工作机任务。'),
          rowLink('迁移评估与交接清单',r.enabled.length+' 项本机计划',()=>jump(()=>env.schedules('','','','',true))))
      }else{
        section(el,'关联 Bot · '+r.bots.length)
        for(const other of r.bots)el.append(botLink(r,other))
      }
    }
    section(el,b?'设备工作 · '+d.name:'当前工作')
    const [title,note]=currentWork(r,now)
    el.append(rowLink(title,note,()=>jump(()=>env.records({device:id})),'records'))
    for(const run of db.runs.filter(t=>t.device===id && t.source==='monitor' && (!b||watchFor(b)?.id!==t.id))){
      el.append(rowLink(run.title,run.project+' · '+D.state[run.state],()=>jump(()=>env.work('all',run.id,run.project)),'projects'))
    }
    for(const [heading,items] of [['今日成功',r.done],['接下来',r.upcoming]]){
      section(el,heading+' · '+items.length)
      for(const j of items.slice(0,4))el.append(rowLink(j.title,(j.successAt?hm(j.successAt):moment(j.nextAt,now))+' · '+D.scheduleNames[j.source],()=>jump(()=>env.schedules('',id,j.source,j.title))))
      if(!items.length)el.append(node('p','help',r.available?'暂无可核实的记录。':'尚无有效计划数据。'))
    }
    el.append(button('全部定时任务','schedules',()=>jump(()=>env.schedules('',id)),'action'))
  }
  const editor=$('editor')
  const dismiss=()=>editor.close()
  function field(form,text,control){
    const label=node('label','field')
    label.append(node('span','',text),control)
    form.append(label)
    return control
  }
  function select(items,value){
    const sel=node('select')
    for(const [key,text] of items)sel.add(new Option(text,key))
    if(value!=null)sel.value=value
    return sel
  }
  function input(placeholder,value='',limit=24){
    const el=node('input')
    el.placeholder=placeholder;el.value=value;el.maxLength=limit;el.autocomplete='off'
    return el
  }
  function editBot(id,existing){
    const eligible=all.filter(r=>r.role!=='coordinator'&&r.role!=='service')
    const form=popup(editor,existing?'编辑 Bot':'添加 Bot','bot',dismiss)
    if(!eligible.length){form.append(node('p','help','请先在设备清单接入工作机。主网关和只读服务不承担 Bot 任务。'));return}
    const device=field(form,'关联设备',select(eligible.map(r=>[r.d.id,r.d.name]),id??eligible[0].d.id))
    device.disabled=!!existing
    const fields=node('div','form-pair')
    form.append(fields)
    const name=field(fields,'Bot 名称',input('例如 资料研究员',existing?.name))
    const role=field(fields,'职责',input('例如 资料搜集与整理',existing?.role))
    const engine=field(form,'执行后端',select(Object.entries(D.engines),existing?.engine??'native'))
    const watch=field(form,'关联项目监测（选填）',select([]))
    const bound=profiles.find(p=>p.device===id&&p.bot.id===existing?.id)?.watch
    function monitors(){
      const choices=db.runs.filter(r=>r.source==='monitor' && r.device===device.value)
      watch.replaceChildren(new Option('不关联',''),...choices.map(r=>new Option(r.title,r.id)))
      if(bound&&choices.some(r=>r.id===bound))watch.value=bound
      watch.parentElement.hidden=!choices.length
    }
    monitors()
    const tip=node('p','help')
    form.append(tip)
    function updateTip(){
      const d=byID(device.value).d
      engine.options[0].text='设备主 Agent · '+d.runtime
      tip.textContent=engine.value!=='native'?'仅登记偏好。未验证独立适配器，不可通过此角色派单。':
        d.node?.role==='worker'?'在原有授权下共享设备主 Agent，按角色区分任务回执。':'设备目前只能观察，添加角色不会开放派单。'
    }
    engine.disabled=!!existing
    engine.onchange=updateTip
    device.onchange=()=>{monitors();updateTip()}
    updateTip()
    let avatar=existing?.avatar??(all.flatMap(r=>r.bots).length%8)
    const palette=node('div','avatars')
    for(let n=0;n<8;n++){
      const btn=button('','',()=>{
        avatar=n
        Array.from(palette.children).forEach((el,i)=>el.setAttribute('aria-pressed',String(i===n)))
      })
      btn.setAttribute('aria-label','头像 '+(n+1))
      btn.append(face(n));btn.setAttribute('aria-pressed',String(n===avatar));palette.append(btn)
    }
    section(form,'头像');form.append(palette)
    form.append(node('p','help',live&&!memory?'仅将角色资料保存在此浏览器。请勿填写凭据、地址或私人指令。':'仅本页有效，刷新后重置。'))
    const error=node('p','validation')
    error.setAttribute('role','alert')
    form.append(error)
    const save=button(existing?'保存修改':'添加 Bot','check',()=>{
      const r=byID(device.value)
      if(!r||!D.botText(name.value.trim())||!D.botText(role.value.trim())){error.textContent='请填写有效的名称和职责，各限 24 字，不能包含敏感信息。';return}
      if(!existing && r.bots.length>=13){error.textContent='这台设备已达到 12 个额外角色的上限。';return}
      if(r.bots.some(b=>b.id!==existing?.id && b.name.toLowerCase()===name.value.trim().toLowerCase())){error.textContent='这台设备上已有同名 Bot。';return}
      const uid=existing?.id??'cu-'+Array.from(crypto.getRandomValues(new Uint8Array(16)),v=>'abcdef'[v%6]).join('')
      const bot={id:uid,name:name.value.trim(),role:role.value.trim(),engine:engine.value,avatar}
      D.validateBot(bot)
      profiles=profiles.filter(p=>p.device!==device.value || p.bot.id!==uid)
      profiles.push({device:device.value,bot,...(watch.value?{watch:watch.value}:{})})
      saveLocal();expandedDevice=device.value
      dismiss();drawer=null;$('findBot').value='';render();openDetail(device.value,uid)
      toast(memory||!live?'已在本页更新，刷新后重置':existing?'已保存 Bot 资料':'已关联到 '+r.d.name)
    },'launch')
    const bar=node('div','dialog-actions')
    bar.append(button('取消','',dismiss,'action'),save);form.append(bar)
    name.focus()
  }

  const guidance=window.CueGuide({...env,glyph,button,toast})
  function compose(preferred,initialText='',scope='',origin='',thread=null,track=null){
    const form=popup(editor,thread?(thread.kind==='branch'?'发起旁支':'接续原会话'):'新建任务','bolt',dismiss)
    const preview=!live && getData().example
    const options=all.flatMap(r=>r.bots.filter(b=>canAssign(r,b)||preview&&r.role==='worker'&&b.engine==='native'&&online(r)).map(b=>({d:r.d,b})))
    if(thread&&!options.some(({d,b})=>d.id===thread.device&&b.id===thread.bot)){
      form.append(node('p','help','原 Bot 目前不可派单，请刷新设备或核对清单。'));return
    }
    if(!options.length){
      form.append(node('p','help',live?'当前没有可派单的已授权 Bot。请刷新设备并核对主 Agent 与清单授权。':'导入的报告只用于查看，不能生成派单。'))
      if(live)form.append(button('刷新全部','pulse',()=>{dismiss();env.refresh('')},'action'))
      return
    }
    const task=node('textarea')
    task.placeholder='描述任务、范围和验收要求，输入 @ 选择 Bot…'
    task.maxLength=1600
    task.value=initialText
    field(form,'交给团队的任务',task)
    const mentions=node('div','mentions')
    form.append(mentions)
    const project=field(form,'项目（选填）',input('填写项目名，便于跟踪回执'))
    if(scope&&D.botText(scope))project.value=scope
    project.disabled=!!thread
    section(form,thread?'沿用原设备和 Bot':'选择 Bot · 多选将并行对照')
    const group=node('div','assignees')
    const boxes=options.map(({d,b})=>{
      const row=node('label')
      const box=node('input');box.type='checkbox'
      box.checked=!!preferred&&preferred.device===d.id&&preferred.id===b.id
      if(thread){box.disabled=true;row.hidden=!box.checked}
      row.append(box,face(b.avatar),label(b.name,d.name+' · '+b.backend+' · '+b.role))
      group.append(row);return box
    })
    const help=live&&!thread?guidance.compose(task,project,options,boxes):null
    if(help)form.insertBefore(help.line,mentions)
    form.append(group,node('p','help',preview?'虚构设备，仅演示交接流程。':'只生成交给 Codex 的任务单。任务正文不保存，执行前需逐项确认。'))
    const res=node('select')
    res.setAttribute('aria-label','任务资源')
    const refreshResources=()=>{
      const selected=options.filter((o,i)=>boxes[i].checked)
      const own=selected.length===1?getData().guide?.resources?.[selected[0].d.id]||[]:[]
      const current=res.value
      res.replaceChildren(new Option('普通助手任务',''))
      for(const k of own)res.add(new Option(({device:'独占整台设备',build:'重构建',vm:'虚拟机',desktop:'独占测试桌面'})[k]||'唯一写入 · '+k.slice(6),k))
      if(own.includes(current))res.value=current
      res.hidden=!own.length
    }
    for(const box of boxes)box.addEventListener('input',refreshResources)
    refreshResources()
    form.append(res)
    let actionId=''
    const error=node('p','validation');error.setAttribute('role','alert')
    const output=node('div','handoff-output')
    const bar=node('div','dialog-actions')
    const draft=button('生成任务单','arrow',()=>{
      const targets=options.filter((o,i)=>boxes[i].checked)
      error.textContent=''
      if(live && targets.some(({d,b})=>{
        const role=botBy(d.id,b.id)
        return !role || role.name!==b.name || role.role!==b.role || !canAssign(byID(d.id),role)
      })){error.textContent='设备或 Bot 状态已变化，请重新选择。';return}
      let content
      if(res.value&&(!getData().guide?.resources?.[targets[0]?.d.id]?.includes(res.value)||targets.length!==1)){error.textContent='授权已变化，请核对工作机和资源。';return}
      if(res.value&&!actionId)actionId=crypto.randomUUID().replaceAll('-','')
      const cue=live&&track?crypto.randomUUID().replaceAll('-',''):undefined
      try{content=D.handoff({targets,origin,thread,project:project.value.trim(),task:task.value,resource:res.value,actionId,cue})}
      catch(e){error.textContent=e.message;return}
      if(live&&window.CueGuideModel.classify(task.value)==='models'){error.textContent='仅局域网任务请使用专用模型预览。常规助手可能调用云端。';return}
      if(cue)track(cue,targets)
      help?.record(targets)
      const result=node('textarea')
      result.value=preview?'离线样例，不能执行。\n'+content:content
      result.readOnly=true;result.setAttribute('aria-label','任务单预览')
      const note=node('p','help',preview?'此预览不连接任何设备。':'复制到 Codex 并逐项确认。后台接手后可继续对话，进度看工作收件箱。')
      output.replaceChildren(note,result)
      if(!preview)output.append(button('复制给 Codex','copy',async()=>{
        try{await navigator.clipboard.writeText(content);toast('已复制任务单，尚未派发');dismiss()}
        catch{result.focus();result.select();note.textContent='请手动复制选中的任务单。'}
      },'launch'))
      result.scrollIntoView({block:'nearest'})
    },'launch')
    bar.append(button('取消','',dismiss,'action'),draft)
    form.append(error,bar,output)
    form.oninput=()=>{actionId='';output.replaceChildren();error.textContent=''}
    function lookup(){
      mentions.replaceChildren()
      const end=task.selectionStart
      const hit=task.value.slice(0,end).match(/(?:^|\s)@([^\s@]*)$/u)
      if(!hit)return
      options.forEach(({d,b},i)=>{
        if(![d.name,b.name,b.role,b.backend].join(' ').toLowerCase().includes(hit[1].toLowerCase()))return
        const pick=rowLink(b.name,d.name+' · '+b.role,()=>{
          boxes[i].checked=true
          task.setRangeText('',end-1-hit[1].length,end,'end')
          mentions.replaceChildren()
          refreshResources();actionId='';help?.draw()
          output.replaceChildren()
          task.focus()
        },boxes[i].checked?'check':'plus')
        pick.prepend(face(b.avatar));mentions.append(pick)
      })
    }
    task.oninput=lookup
    task.onkeydown=e=>{
      if(e.isComposing||!mentions.firstChild)return
      if(e.key==='Enter'){e.preventDefault();mentions.firstChild.click()}
      if(e.key==='Escape'){e.preventDefault();mentions.replaceChildren()}
    }
    task.addEventListener('click',lookup)
    task.focus()
  }
  const tasks=window.CueTasks({...env,glyph,button,tool,label,toast,botName:eventName,focusWork:t=>dialogue.focusWork(t),board:t=>board.open('',t),
    prepare:(t,text,kind)=>compose(t.run?.bot?botBy(t.d.id,t.run.bot):null,text,t.project,t.id,kind?{kind,receipt:t.run.id.slice(4),device:t.d.id,bot:t.run.bot}:null)})
  const board=window.CueBoard({...env,glyph,button,tool,face,label,compose,botBy,byID,
    tasks,canAssign,rows:()=>all})
  $('sideBoard').onclick=()=>board.open()
  const dialogue=window.CueDialogue({...env,glyph,button,logo,compose,onMap,face,label,
    navigate:id=>$(id).click(),
    context:()=>({...getData(),rows:all,items:tasks.items(),live,version:versionText,
      pins:tasks.pins(),deferred:t=>!!tasks.notice(t)?.until,watchFor,
      expired:id=>expired(id)||(live&&Date.now()-Date.parse(db.capturedAt)>300000),problem:env.problem,
      eligible:(r,b)=>!!b&&(canAssign(r,b)||(!live&&getData().example&&r.role==='worker'&&b.engine==='native'&&online(r)))}),
    active:tasks.active,mark:markSelection,clear:()=>{if(selection)closePanel()},
    detail:scope=>{
      dialogue.close()
      if(scope.task)return tasks.open(scope.task)
      openDetail(scope.id,scope.bot)
    },
    task:tasks.open,map:()=>{mode='map';if(getData().tab!=='overview')$('overview').click();else render()}
  })
  function update(){
    const data=getData()
    db=data.snapshot;now=data.now
    candidates=data.candidates
    guidance.sync()
    let ordinal=0
    all=D.teamRows(db,now).map(r=>{
      const bots=D.botsFor(r,ordinal,profileFor(r.d.id))
      if(bots.length)ordinal++
      return {...r,bots}
    })
    const overview=data.tab==='overview',mapView=overview&&mode==='map'
    document.body.dataset.view=data.tab
    document.body.dataset.layout=mapView?'map':'list'
    $('panorama').hidden=!overview
    $('mapBody').hidden=!mapView
    $('showMap').setAttribute('aria-pressed',String(mapView))
    $('showTable').setAttribute('aria-pressed',String(!mapView))
    $('team').hidden=!overview||mapView
    $('metrics').hidden=!overview||mapView
    $('home').hidden=!overview||mapView
    $('routing').hidden=mapView||$('routing').hidden
    $('syncTime').textContent=live?'更新于 '+hm(db.capturedAt):data.example?'离线示例 · 虚构设备与任务':'离线报告'
    $('breadcrumb').textContent=overview?'调度中心':data.tab==='tasks'?'全部任务':$('heading').textContent
    $('compose').hidden=!live&&!data.example
    $('autoMenu').hidden=!live
    tasks.update(data)
    board.update(data)
    dialogue.update()
    queue=queueItems()
    buildSide()
    if(mapView){renderSummary();map()}
    updatePane(mapView)
    $('returnMap').hidden=!returnPoint||!$('backTasks').hidden
  }
  // Build once per search so live refresh cannot reorder the active result.
  const finder=$('finder')
  const quick=$('quickOpen')
  quick.prepend(glyph('search'))
  quick.querySelector('kbd').textContent=/Mac|iPhone|iPad/.test(navigator.platform)?'⌘ K':'Ctrl K'
  function openFinder(){
    if(editor.open||modal.open||finder.open)return
    const entries=[]
    function add(title,sub,icon,go,other=''){
      entries.push({title,sub,icon,go,search:[title,sub,other].join(' ').toLowerCase()})
    }
    for(const item of nav.destinations){
      if(item.id==='sideBoard'&&!board.available())continue
      add(item.title,item.sub,item.icon||item.id,()=>$(item.id).click(),item.aliases.join(' '))
    }
    for(const r of all){
      const {d}=r
      add(d.name,(r.role==='coordinator'?'主网关':r.role==='service'?'只读服务':'设备')+' · '+d.runtime,'devices',()=>locate(d.id),d.os)
      for(const b of r.bots)add(b.name,'Bot · '+d.name+' · '+b.role,'bot',()=>locate(d.id,b.id),b.backend)
    }
    for(const t of D.projectRows(db,now)){
      const info=[t.source==='monitor'?'项目监测':D.source[t.source],t.project,byID(t.device).d.name,D.state[t.state]].filter(Boolean)
      add(t.title,info.join(' · '),'projects',()=>getData().tab==='tasks'?tasks.task(t):jump(()=>env.work('all',t.id,t.project)),t.bot&&eventName(t))
    }
    for(const j of D.scheduleRows(db,now)){
      add(j.title,'定时任务 · '+j.deviceName+' · '+D.scheduleNames[j.source],'schedules',
        ()=>getData().tab==='tasks'?tasks.schedule(j):jump(()=>env.schedules('',j.device,j.source,j.title)))
    }
    function locate(id,key){
      $('findBot').value=''
      mode='map'
      $('overview').click()
      openDetail(id,key)
      if(!modal.open)$('graph').querySelector('[aria-current]')?.focus({preventScroll:true})
    }
    let current=0,results=[]
    const search=input('搜索设备、助手、任务或工具','',100)
    const bar=node('div','find-bar')
    const list=node('div','find-list')
    search.setAttribute('role','combobox')
    search.setAttribute('aria-label','快速查找')
    search.setAttribute('aria-expanded','true')
    search.setAttribute('aria-controls','matches')
    list.id='matches';list.setAttribute('role','listbox')
    bar.append(glyph('search'),search,tool('关闭查找','close',()=>finder.close()))
    const hint=node('small','find-hint','↑ ↓ 选择　 ↵ 打开　 Esc 关闭')
    finder.replaceChildren(bar,list,hint)
    function selectResult(i){
      if(!results.length)return
      current=(i+results.length)%results.length
      Array.from(list.children).forEach((row,n)=>row.setAttribute('aria-selected',String(current===n)))
      search.setAttribute('aria-activedescendant',list.children[current].id)
      list.children[current].scrollIntoView({block:'nearest'})
    }
    function pick(n){
      finder.close()
      results[n].go()
    }
    function match(){
      results=D.quickMatches(entries,search.value)
      list.replaceChildren()
      search.removeAttribute('aria-activedescendant')
      results.forEach(({title,sub,icon},i)=>{
        const b=rowLink(title,sub,()=>pick(i),'next')
        b.prepend(glyph(icon));b.id='match'+i;b.tabIndex=-1
        b.setAttribute('role','option')
        list.append(b)
      })
      if(!results.length)list.append(node('p','empty-msg','没有找到相关设备或工作'))
      selectResult(0)
    }
    search.oninput=match
    search.onkeydown=e=>{
      if(e.isComposing)return
      if(['ArrowDown','ArrowUp'].includes(e.key)){
        e.preventDefault()
        selectResult(current+(e.key==='ArrowDown'?1:-1))
      }
      if(e.key==='Enter'&&results.length){e.preventDefault();pick(current)}
    }
    finder.showModal()
    match()
    search.focus()
  }
  quick.onclick=openFinder
  finder.onclose=()=>{if(!finder.open)finder.replaceChildren()}
  for(const [id,key] of Object.entries({toggleSide:'menu',closeSide:'close',newBot:'plus',showMap:'tree',showTable:'table',compose:'plus',lens:'search',fitGraph:'max'}))$(id).prepend(glyph(key))
  $('autoMenu').querySelector('summary').append(glyph('down'))
  $('findBot').oninput=map
  $('showMap').onclick=()=>{mode='map';render()}
  $('showTable').onclick=()=>{mode='list';render()}
  $('inbox').onclick=()=>{inboxFilter='all';showInbox()}
  $('compose').onclick=()=>compose()
  $('addBot').onclick=$('newBot').onclick=()=>editBot()
  const mobile=matchMedia('(max-width:980px)')
  function sidebar(open){
    const restore=!open&&$('side').contains(document.activeElement)
    if(!open)toolsPage(false,false)
    $('shade').hidden=!open||!mobile.matches
    document.body.classList.toggle('side-open',open&&mobile.matches)
    document.body.classList.toggle('side-closed',!open&&!mobile.matches)
    $('toggleSide').setAttribute('aria-expanded',String(open))
    $('side').inert=!open
    if(open&&mobile.matches)$('closeSide').focus({preventScroll:true})
    else if(restore)$('toggleSide').focus({preventScroll:true})
    redraw()
  }
  sidebar(!mobile.matches)
  mobile.addEventListener('change',()=>sidebar(!mobile.matches))
  $('toggleSide').after(logo())
  $('toggleSide').onclick=()=>sidebar($('side').inert)
  $('shade').onclick=$('closeSide').onclick=()=>sidebar(false)
  $('side').addEventListener('click',e=>{
    const target=e.target.closest('button')
    if(!target||target.matches('.fold,#cueTools,#toolsBack,#closeSide'))return
    if(target.id==='overview')mode='map'
    if(target.id!=='quickOpen')toolsPage(false,false)
    if(mobile.matches)sidebar(false)
    if(!target.closest('#cueRail,#quickOpen,#sideBoard,#showGuide,#addBot'))dialogue.close()
  },true)
  modal.onclose=()=>{if(!modal.open&&!isDocked())closePanel()}
  editor.onclose=()=>{
    if(editor.open)return
    editor.replaceChildren()
    if(drawer&&(modal.open||isDocked()))updatePane(onMap())
  }
  for(const el of [editor,modal,finder])el.addEventListener('click',e=>{
    if(e.target!==el)return
    const box=el.getBoundingClientRect()
    if(e.clientX<box.left||e.clientX>box.right||e.clientY<box.top||e.clientY>box.bottom)el.close()
  })
  document.addEventListener('click',e=>{if(!e.target.closest('#autoMenu'))$('autoMenu').open=false})
  $('side').addEventListener('keydown',e=>{
    if(e.key==='Escape'&&!e.isComposing&&!$('workspaceNav').hidden){
      e.preventDefault();e.stopPropagation();toolsPage(false)
    }
  })
  document.addEventListener('keydown',e=>{
    if(document.querySelector('dialog[open]')||e.isComposing)return
    if((e.metaKey||e.ctrlKey)&&!e.altKey&&e.key.toLowerCase()==='k'){
      e.preventDefault()
      openFinder()
      return
    }
    if(e.key==='Escape'){
      if(mobile.matches)sidebar(false)
      else if(isDocked()&&!e.target.closest('input,select,textarea'))closePanel()
    }
    if(getData().tab==='tasks')return
    if(e.key==='/'&&!e.metaKey&&!e.ctrlKey&&!e.altKey&&!e.target.closest('input,textarea,select')){
      e.preventDefault();mode='map';$('overview').click();$('findBot').focus()
    }
  })
  return {update,remember:tasks.remember,task:tasks.task,schedule:tasks.schedule,storageKey,name:eventName,
    discuss:j=>{const t=tasks.items().find(t=>t.id===window.CueTaskModel.jobKey(j));if(t)dialogue.inspect(t);else toast('同名或过期计划，请先核对来源')},
    sync:()=>{readLocal();render()},reset:()=>{board.reset();dialogue.reset();tasks.reset();closePanel();entered=false;profiles=[];mode='map';expandedDevice='';toolsPage(false,false);$('sideTeam').open=true;$('findBot').value=''}}
}
