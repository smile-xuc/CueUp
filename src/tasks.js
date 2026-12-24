// Work mode consumes the same validated snapshot as the overview. No transport here.
;window.CueTasks=function(env){
  'use strict'
  const {node,button,tool,glyph,exact,hm,moment,toast,live}=env
  const $=id=>document.getElementById(id)
  const D=window.Desk,M=window.CueTaskModel
  const root=$('taskDesk'),tree=$('taskTree'),tabs=$('taskTabs'),panes=$('taskPanes')
  const query=$('taskQuery'),group=$('taskGroup'),dialog=$('groupDialog')
  const small=matchMedia('(max-width:800px)')
  const child=env.childWindow
  const windowId=child?.[2]||history.state?.cueupWindow
  if(child&&live)history.replaceState({cueupWindow:windowId},'','#tasks')
  const storeKey='cueup.work.v1'+(/^[a-f0-9]{16}$/.test(windowId)?'.'+windowId:'')
  let saved=null,persistent=live
  if(live)try{saved=JSON.parse(localStorage.getItem(storeKey))}catch{persistent=false}
  let state=null,data,items=[],byId=new Map(),pending='',showBack=false
  const changed=new Set(),folded=new Set(),drafts=new Map(),positions=new Map(),openedDrafts=new Set()
  const visible=()=>data?.tab==='tasks'
  const trail=M.navigation()
  const pageKey=M.key([Date.now(),Math.random()])
  let nativeHistory=true,requestedStep=null
  function visit(){
    if(!data.ready)return
    const op=trail.visit(state.active)
    if(!nativeHistory||!op)return
    try{
      // Keep task identifiers, drafts and titles out of the URL and history state.
      history[op]({...history.state,cuePage:pageKey,cueStep:trail.token()},'')
    }catch{nativeHistory=false}
  }
  function travel(direction){
    const dest=trail.target(state,direction)
    if(!dest)return
    if(nativeHistory&&history.state?.cuePage===pageKey&&history.state.cueStep===trail.token()){
      requestedStep=dest.index
      history.go(dest.index-trail.index())
      return
    }
    trail.seek(dest.index)
    choose(dest.id)
  }
  window.addEventListener('popstate',event=>{
    const requested=requestedStep
    requestedStep=null
    if(!nativeHistory||event.state?.cuePage!==pageKey||!state)return
    const index=trail.find(event.state.cueStep)
    if(index<0||index===trail.index())return
    const direction=Math.sign(index-trail.index())
    const dest=trail.target(state,direction,index)
    if(!dest||document.querySelector('dialog[open]')){
      history.go(trail.index()-index)
      return
    }
    if(dest.index!==index){history.go(dest.index-index);return}
    trail.seek(index)
    // A different view may share this step. Let hashchange render that view
    // after restoring its task. A task toolbar jump always stays in work mode.
    if(live&&(!visible()||location.hash!=='#tasks')&&requested!==index){
      selectTask(dest.id)
      return
    }
    choose(dest.id)
  })
  function navigationButtons(){
    for(const [id,step,label] of [['taskBack',-1,'后退'],['taskForward',1,'前进']]){
      const t=byId.get(trail.target(state,step)?.id)
      const b=$(id)
      b.disabled=!t
      b.title=(t?label+'到 '+t.title:label)+' · Alt + '+(step<0?'←':'→')
    }
  }
  if(child)pending=child[1]
  const work=window.CueWorkTools(env,{
    items:()=>items,state:()=>state,data:()=>data,drafts,saved,
    paint:()=>{remember();draw(true)},split,save,
    restore:s=>{trail.clear();state=s;query.value='';folded.clear();save();env.tasks()},
    compare:(t,other)=>{
      if(small.matches)return choose(other.id)
      remember();state.anchor='';M.activate(state,t.id);M.split(state,other.id);draw(true)
    }
  })
  function save(){
    saved={...state,...work.view()}
    if(!persistent)return
    try{localStorage.setItem(storeKey,JSON.stringify(saved))}
    catch{persistent=false;toast('浏览器存储不可用，改动仅本页有效')}
  }
  function reset(){
    work.reset();trail.clear()
    state=saved=null;pending='';showBack=false;byId.clear()
    for(const memory of [changed,folded,drafts,positions,openedDrafts])memory.clear()
    query.value='';delete root.dataset.started;root.classList.remove('queue-open');panes.replaceChildren()
    if(dialog.open)dialog.close()
  }
  function update(next){
    data=next
    const {snapshot,now,checked}=next
    items=M.collect(snapshot,now,checked,id=>live&&env.expired(id))
    for(const t of items){
      if(t.run?.bot)t.bot=env.botName(t.run)
      const prev=byId.get(t.id)
      if(byId.size&&M.notice(prev,t))changed.add(t.id)
    }
    work.sync()
    byId=new Map(items.map(t=>[t.id,t]))
    for(const id of changed)if(!byId.has(id))changed.delete(id)
    // A failed probe can temporarily remove a whole source. Retain its saved
    // tabs until a valid snapshot is available again.
    if(items.length)state=M.restore(saved||state,items)
    const reveal=!!pending
    if(pending&&data.ready&&(byId.has(pending)||!snapshot.devices.some(d=>env.pending(d.id).length))){
      if(byId.has(pending)){M.activate(state,pending);work.read(byId.get(pending),false,false);save()}
      else toast('来源暂不可用或存在同名计划，请在队列中核对')
      pending=''
    }
    root.hidden=!visible()
    if(visible()||data.tab==='overview')showBack=false
    $('backTasks').hidden=!showBack
    if(!visible()){updateBadge();return}
    $('breadcrumb').textContent='全部任务'
    if(!items.length||!state){
      tree.replaceChildren();tabs.replaceChildren()
      panes.replaceChildren(node('p','task-blank','当前没有可用的任务记录。请先刷新设备，或接入计划、项目监测和任务回执。'))
      $('taskCount').textContent='0'
      $('taskBack').disabled=$('taskForward').disabled=$('lastTask').disabled=$('splitTasks').disabled=true
      updateBadge()
      return
    }
    if(!state.active&&!state.tabs.length&&!root.dataset.started&&!pending){
      const first=M.organize(items,state).flatMap(g=>g.rows).find(t=>!work.notice(t).until)||items[0]
      M.activate(state,first.id)
      if(!saved)saved=state
    }
    root.dataset.started='yes'
    draw(reveal)
  }
  function updateBadge(){
    $('taskUpdates').hidden=!changed.size
    $('taskUpdates').textContent=changed.size+' 项有更新'
  }
  function enter(id=''){
    pending=id
    if(id)query.value=''
    root.classList.remove('queue-open')
    env.tasks()
  }
  function leave(go){
    showBack=true
    go()
  }
  function selectTask(id){
    remember()
    M.activate(state,id)
    work.read(byId.get(id),false,false)
    root.classList.remove('queue-open')
    save()
  }
  function choose(id){
    if(!byId.has(id))return
    selectTask(id)
    env.render();list(true);tabStrip(true)
  }
  function close(id){
    remember()
    trail.forget(id)
    M.close(state,id)
    draw(true)
  }
  function previous(){
    const id=state&&M.previous(state)
    if(id)choose(id)
  }
  function split(){
    if(!state?.active)return
    remember()
    if(state.anchor)state.anchor=''
    else{
      const other=M.previous(state)||M.organize(items,state,query.value,changed)
        .flatMap(g=>g.rows).find(t=>t.id!==state.active)?.id
      if(!other)return toast('请先打开第二项任务，或清除筛选')
      M.split(state,other)
    }
    draw(true)
  }
  function togglePin(t){
    remember()
    state.pins=state.pins.includes(t.id)?state.pins.filter(x=>x!==t.id):[t.id,...state.pins]
    folded.delete('pins')
    draw(true)
  }
  function assign(t){
    const title=node('h2','','设置工作组')
    const desc=node('p','',t.title+' · '+t.d.name)
    const input=node('input')
    input.placeholder='例如 新版验收'
    input.maxLength=24;input.value=state.names[t.id]||'';input.autocomplete='off'
    input.setAttribute('aria-label','工作组名称')
    const recent=node('div','group-choices')
    for(const name of new Set(Object.values(state.names))){
      recent.append(button(name,'group',()=>{input.value=name;input.focus()},'action'))
    }
    const note=node('p','help',(persistent?'仅保存在当前浏览器。':'仅本页有效。')+'不修改项目或远端任务，请勿填写敏感信息。')
    const actions=node('div','dialog-actions')
    function apply(name){
      if(!byId.has(t.id)){dialog.close();toast('该任务已不在当前快照中');return}
      if(name)state.names[t.id]=name
      else delete state.names[t.id]
      state.mode='group'
      folded.clear()
      dialog.close()
      remember();draw(true)
    }
    function submit(){
      const name=input.value.trim()
      if(!M.validName(name)){note.textContent='请输入 1 至 24 字的工作组名称，不能包含敏感信息。';return}
      apply(name)
    }
    input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)submit()}
    if(state.names[t.id])actions.append(button('移出组','',()=>apply(''),'action'))
    actions.append(button('取消','',()=>dialog.close(),'action'),button('保存','check',submit,'launch'))
    dialog.replaceChildren(title,desc,input,recent,note,actions)
    dialog.showModal();input.focus()
  }
  function remember(){
    for(const body of panes.querySelectorAll('.task-scroll')){
      positions.set(body.dataset.key,body.scrollTop)
    }
  }
  function draw(reveal=false){
    if(!state||!visible())return
    env.focusWork(byId.get(state.active))
    const focus=document.activeElement
    const typing=focus?.matches('.follow-draft')?{id:focus.dataset.key,start:focus.selectionStart,end:focus.selectionEnd}:null
    const ids=[state.anchor,state.active].filter(id=>byId.has(id))
    if(!document.hidden&&!root.classList.contains('queue-open'))for(const id of ids){
      if(id===state.active||!small.matches)changed.delete(id)
    }
    group.value=state.mode
    updateBadge()
    visit()
    list(reveal)
    tabStrip(reveal)
    panes.classList.toggle('split',ids.length===2)
    panes.replaceChildren(...ids.map(id=>pane(byId.get(id))))
    work.divider(panes)
    if(!ids.length){
      const blank=node('div','task-blank')
      blank.append(glyph('tasks'),node('strong','','从队列选择一项工作'),node('p','','关闭标签只整理当前视图，不会停止任务。'))
      if(small.matches)blank.append(button('打开任务队列','menu',toggleQueue,'action'))
      panes.append(blank)
    }
    for(const body of panes.querySelectorAll('.task-scroll'))body.scrollTop=positions.get(body.dataset.key)||0
    if(typing){
      const field=Array.from(panes.querySelectorAll('.follow-draft')).find(f=>f.dataset.key===typing.id)
      if(field){field.focus({preventScroll:true});field.setSelectionRange(typing.start,typing.end)}
    }
    if(reveal)save()
  }
  function status(t){
    return node('span','task-tag '+t.status,t.label)
  }
  function mark(t){
    const el=node('i','task-dot '+t.status)
    if(changed.has(t.id)){el.classList.add('new');el.title='上次查看后有变化'}
    return el
  }
  function list(reveal=false){
    if(!state)return
    let groups=M.organize(items,state,query.value,changed)
    if(state.mode==='status'){
      const later=groups.flatMap(g=>g.rows.filter(t=>work.notice(t).until))
      if(later.length){
        groups=groups.map(g=>({...g,rows:g.rows.filter(t=>!work.notice(t).until)})).filter(g=>g.rows.length)
        later.sort((a,b)=>work.notice(a).until-work.notice(b).until)
        groups.push({title:'暂缓',id:'later',rows:later})
      }
    }
    const count=groups.reduce((n,g)=>n+g.rows.length,0)
    $('taskCount').textContent=String(count)
    const y=tree.scrollTop
    tree.replaceChildren()
    if(!count)tree.append(node('p','empty-msg','没有符合条件的任务'),button('清除筛选','',()=>{query.value='';list()},'action'))
    for(const g of groups){
      if(reveal&&g.rows.some(t=>t.id===state.active))folded.delete(g.id)
      const open=!folded.has(g.id)
      const head=button(g.title,open?'down':'next',()=>{
        if(open)folded.add(g.id);else folded.delete(g.id)
        list()
        Array.from(tree.querySelectorAll('.q-head')).find(b=>b.dataset.group===g.id)?.focus({preventScroll:true})
      },'q-head')
      head.setAttribute('aria-expanded',String(open));head.dataset.group=g.id
      head.append(node('small','',String(g.rows.length)))
      tree.append(head)
      if(!open)continue
      for(const t of g.rows){
        const row=button('','',()=>choose(t.id),'q-task')
        if(t.id===state.active)row.setAttribute('aria-current','true')
        if(t.id===state.anchor)row.classList.add('anchored')
        const sub=[t.d.name,t.bot||t.project||t.origin].filter(Boolean).join(' · ')
        work.dragHandle(row,t.id)
        row.append(mark(t),env.label(t.title,sub))
        if(work.notice(t)?.until)row.append(glyph('clock'))
        else if(t.id===state.anchor)row.append(glyph('split'))
        else if(state.mode!=='status'&&state.pins.includes(t.id))row.append(glyph('pin'))
        else if(changed.has(t.id))row.append(node('span','new-event','更新'))
        else if(state.mode!=='status'||g.id==='pins'||t.status==='attention')row.append(status(t))
        else if(t.job?.nextAt)row.append(node('small','q-time',moment(t.job.nextAt,data.now)))
        row.title=[t.title,sub,t.label].join(' · ')
        tree.append(row)
      }
    }
    tree.scrollTop=y
    if(reveal)tree.querySelector('[aria-current]')?.scrollIntoView({block:'nearest'})
  }
  function tabStrip(reveal){
    const x=tabs.scrollLeft
    tabs.replaceChildren()
    for(const id of state.tabs){
      const t=byId.get(id)
      if(!t)continue
      const tab=node('div','task-tab')
      const open=button(t.title,'',()=>choose(id))
      open.prepend(mark(t))
      open.title=t.d.name+' · '+t.title
      if(id===state.active)open.setAttribute('aria-current','true')
      if(id===state.anchor)tab.classList.add('anchored')
      tab.append(open,tool('关闭标签 '+t.title,'close',()=>close(id)))
      work.dragHandle(tab,id);work.target(tab,id,true)
      tabs.append(tab)
    }
    tabs.scrollLeft=x
    if(reveal)tabs.querySelector('[aria-current]')?.parentElement.scrollIntoView({block:'nearest',inline:'nearest'})
    navigationButtons()
    const last=M.previous(state)
    $('lastTask').disabled=!last
    $('lastTask').title=last?'切回 '+byId.get(last).title+' · Ctrl + 反引号':'切回上一个任务'
    $('splitTasks').disabled=!state.active||items.length<2
    $('splitTasks').setAttribute('aria-pressed',String(!!state.anchor))
    $('splitTasks').title=state.anchor?'退出并排':'并排查看 · 保留当前任务，再选另一项'
    $('splitTasks').setAttribute('aria-label',state.anchor?'退出并排':'并排查看')
  }
  function pane(t){
    const box=node('div','task-pane')
    const upper=node('div','task-tools')
    const pin=state.pins.includes(t.id)
    const grouping=state.names[t.id]
    const star=tool(pin?'取消置顶':'置顶任务','pin',()=>togglePin(t),'pin-task')
    star.setAttribute('aria-pressed',String(pin))
    const folder=button(grouping||'工作组','group',()=>assign(t),'task-folder')
    folder.title=grouping?'更改工作组 · '+grouping:'添加到工作组'
    const isJob=!!t.job,monitor=t.run?.source==='monitor'
    const openSource=()=>leave(()=>isJob?env.schedules('',t.d.id,t.job.source,t.job.title):env.work('all',t.run.id,t.project))
    upper.append(status(t))
    if(t.id===state.anchor)upper.append(node('small','constant',work.view().axis==='y'?'保留在上方':'保留在左侧'))
    const tools=node('div','task-ops')
    tools.append(folder,star)
    upper.append(tools)
    const body=node('div','task-scroll')
    body.dataset.key=t.id
    body.append(node('h2','',t.title))
    const info=node('div','task-owner')
    info.append(env.icon(t.d.os),env.label(t.d.name+(t.bot?'  /  '+t.bot:''),[t.origin,isJob?'定时任务':t.project].filter(Boolean).join(' · ')))
    body.append(info)
    function note(title,desc,tone=''){
      const el=node('div','task-note '+tone)
      el.append(node('strong','',title),node('p','',desc))
      body.append(el)
    }
    const history=node('div','task-history')
    function event(label,text,time){
      const row=node('div','task-event')
      row.append(node('strong','',label),node('span','',text))
      if(time)row.append(node('small','',exact(time)))
      history.append(row)
    }
    if(t.ambiguous){
      note('需要核对计划','同一设备和来源有多条同名计划。请在定时任务里核对频率与时间。此处不合并执行结果。','warn')
    }else if(t.label==='待刷新'){
      note('状态已过期','下面保留上次观测结果。请刷新设备，再判断是否需要跟进。','warn')
    }else if(isJob){
      const j=t.job
      if(j.result==='error'){
        note('上次执行失败','请到 '+t.d.name+' 的 '+t.origin+' 记录中，按上次执行时间核对错误。刷新只检查状态，不会重跑。','warn')
      }else if(t.status==='running')note('任务正在运行','等待来源报告本次结果，避免重复执行。')
      else if(t.status==='planned')note('下一次执行',j.nextAt?moment(j.nextAt,data.now)+' · '+env.cadence(j.rate):'计划已启用，来源未提供下一次运行时间。')
      else note(t.label,'这项计划的运行状态由 '+t.origin+' 管理。')
    }else{
      const r=t.run,m=r.metrics
      const failed=(m?.lanes||[]).filter(l=>l.failed).map(l=>({lane:l,...D.incident(l)}))
        .sort((a,b)=>Number(a.recovered)-Number(b.recovered))
      const advice=D.workAdvice(r)
      if(monitor&&failed.length){
        const f=failed[0]
        note(f.lane.code+' · '+(f.recovered?'后续已成功':f.reason),f.recovered?f.next:f.instruction,f.recovered?'':'warn')
      }else if(t.label==='已核对')note('已在本地核对','核对标记只影响本地提醒，原始回执的验收状态保持不变。')
      else if(advice)note(advice[0],advice[1],t.status==='attention'?'warn':'')
      else if(r.state==='running')note('执行中','已收到执行信号，等待结果回传。')
      else if(monitor&&m)note('监测正常',m.fresh+' / '+m.total+' 路在近 '+m.windowMinutes+' 分钟内有更新。')
      else if(r.state==='accepted')note('已验收',r.evidence)
    }
    if(isJob&&!t.ambiguous){
      const j=t.job
      event('最近一次',M.jobResults[j.result],j.lastAt)
      if(j.previousSuccessAt)event('此前成功','来源报告执行成功',j.previousSuccessAt)
      event('后续计划',env.cadence(j.rate)+(j.nextAt?'':' · 暂无下次时间'),j.nextAt)
    }else if(monitor){
      const m=t.run.metrics
      if(m)event('近 24 小时',m.calls24h+' 次调用 · '+m.failed24h+' 次失败',m.asOf)
      const events=(m?.lanes||[]).flatMap(l=>l.events.map(e=>({...e,code:l.code})))
        .sort((a,b)=>Date.parse(b.startedAt)-Date.parse(a.startedAt))
      for(const e of events.slice(0,4))event(e.code,D.eventLabels[e.state]+(e.reason?' · '+D.failureReasons[e.reason][0]:''),e.startedAt)
    }else if(t.run){
      const r=t.run
      if(r.startedAt)event('发起任务',t.origin,r.startedAt)
      event('来源状态',D.state[r.state],r.recordedAt)
      if(r.evidence&&r.state!=='accepted')event('已有说明',r.evidence)
      if(/^(?:cli|tg)-[a-f0-9]{32}$/.test(r.id))event('回执标识',r.id.split('-')[1].slice(0,6))
    }
    const actions=node('div','task-links')
    actions.append(button(isJob?'查看原计划':monitor?'查看分路诊断':'查看原始记录','arrow',openSource,'task-detail-link'))
    if(!t.ambiguous&&(live||data.example))actions.append(button('协作留言','activity',()=>env.board(t),'task-detail-link'))
    if(t.run?.state==='review'){
      const checked=data.checked.has(t.run.id)
      actions.append(button(checked?'撤销核对':'标记已核对','check',()=>env.markChecked(t.run,!checked),'action'))
    }
    if(live&&['stale','attention','running'].includes(t.status)){
      const busy=env.pending(t.d.id).length>0
      const refresh=button(busy?'刷新中…':'刷新此设备','pulse',()=>env.refresh(t.d.id),'action')
      refresh.disabled=busy
      actions.append(refresh)
    }
    if(history.childElementCount)body.append(node('h3','task-subhead','执行与计划'),history)
    body.append(actions)
    work.decorate(t,tools,body);work.target(box,t.id,false)
    if(t.run?.state==='review')body.append(node('small','task-help','核对只整理提醒，不会自动验收。'))
    const linked=window.CueOrganizer.related(t,items)
    const peers=items.filter(x=>x.id!==t.id&&!linked.includes(x)&&((grouping&&state.names[x.id]===grouping)||(!grouping&&t.project&&x.project===t.project)))
    if(peers.length){
      body.append(node('h3','task-subhead',(grouping?'同组':'同项目')+' · '+(grouping||t.project)))
      for(const other of peers.slice(0,4)){
        const link=button('','',()=>choose(other.id),'peer-task')
        link.append(mark(other),env.label(other.title,other.d.name),status(other),glyph('next'))
        body.append(link)
      }
    }
    box.append(upper,body)
    if(!t.ambiguous&&(live||data.example)){
      const composer=node('details','follow')
      const summary=node('summary','','跟进草稿')
      composer.open=openedDrafts.has(t.id)
      composer.ontoggle=()=>{
        if(!composer.isConnected)return
        if(composer.open)openedDrafts.add(t.id)
        else openedDrafts.delete(t.id)
      }
      const field=node('textarea','follow-draft')
      field.value=drafts.get(t.id)||''
      field.dataset.key=t.id
      field.maxLength=1600
      field.rows=2
      field.placeholder='写下下一步，切换任务时保留草稿…'
      field.setAttribute('aria-label',t.title+' 跟进草稿')
      field.autocomplete='off'
      const wrap=node('div','draft-actions')
      const handoff=button('带入任务单','arrow',()=>env.prepare(t,field.value),'launch')
      handoff.disabled=!field.value.trim()
      field.oninput=()=>{
        if(field.value)drafts.set(t.id,field.value)
        else drafts.delete(t.id)
        summary.textContent=field.value?'跟进草稿 · 已暂存':'跟进草稿'
        handoff.disabled=!field.value.trim()
      }
      wrap.append(node('small','','仅本页 · 刷新页面后清空'),handoff)
      if(field.value)summary.textContent='跟进草稿 · 已暂存'
      composer.append(summary,field,wrap)
      box.append(composer)
    }
    return box
  }
  function toggleQueue(){
    root.classList.toggle('queue-open')
    if(root.classList.contains('queue-open'))query.focus()
  }
  $('hideQueue').append(glyph('close'))
  $('hideQueue').onclick=toggleQueue
  $('tasks').onclick=()=>enter()
  $('backTasks').prepend(glyph('back'))
  $('backTasks').onclick=()=>enter()
  $('taskFilter').prepend(glyph('search'))
  for(const [key,label] of Object.entries(M.modes))group.add(new Option('按'+label,key))
  group.onchange=()=>{
    if(!state)return
    state.mode=group.value;folded.clear();save();list(true)
  }
  query.oninput=()=>list()
  query.onkeydown=e=>{
    if(e.key==='Enter'&&!e.isComposing)tree.querySelector('.q-task')?.click()
    if(e.key==='Escape'&&!query.value)root.classList.remove('queue-open')
  }
  for(const [id,icon,fn] of [['taskBack','back',()=>travel(-1)],['taskForward','arrow',()=>travel(1)],['lastTask','swap',previous],['splitTasks','split',split],['showQueue','menu',toggleQueue]]){
    $(id).append(glyph(icon));$(id).onclick=fn
  }
  document.addEventListener('keydown',e=>{
    if(!visible()||document.querySelector('dialog[open]')||e.isComposing)return
    if(e.ctrlKey&&e.code==='Backquote'){e.preventDefault();previous();return}
    if(e.target.closest('input,textarea,select,[contenteditable]'))return
    if(e.altKey&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey&&['ArrowLeft','ArrowRight'].includes(e.key)){
      e.preventDefault();travel(e.key==='ArrowLeft'?-1:1);return
    }
    if(e.key==='/'&&!e.altKey&&!e.ctrlKey&&!e.metaKey){
      e.preventDefault()
      if(small.matches)root.classList.add('queue-open')
      query.focus()
    }
    if(e.key==='Escape')root.classList.remove('queue-open')
  })
  return {update,remember,reset,items:()=>items,pins:()=>state?.pins||[],active:()=>byId.get(state?.active),open:enter,buckets:work.buckets,notice:work.notice,read:work.read,readAll:work.readAll,defer:work.defer,task:r=>enter(M.runKey(r)),schedule:j=>enter(M.jobKey(j))}
}
