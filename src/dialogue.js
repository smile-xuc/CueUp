// One composer across views. Only an explicit confirmation can send text to the
// configured language model. The handoff path opens the existing local editor.
;window.CueDialogue=function(env){
  'use strict'
  const {node,glyph,button,context,chat,live}=env
  const $=id=>document.getElementById(id)
  const M=window.CueDialogueModel
  const bar=$('cueBar'),input=$('cueInput'),send=$('cueSend'),mic=$('cueMic'),voice=$('cueVoice')
  const panel=$('conversation'),stream=$('cueStream'),scopeButton=$('cueScope'),resetButton=$('cueReset')
  const rooms=new Map()
  const checks=new Map(),routes=new Map(),unread=new Set()
  const returnButton=$('cueReturn')
  const rail=$('cueRail'),related=$('cueContext'),toggle=$('cueToggle')
  const split=matchMedia('(min-width:800px)')
  let visit=0,collapsed=false,peek=false
  let scope={},approval=null,inflight=null,composing=false,lastView='',lastFocus='',origin=null
  const selected=()=>M.scopeInfo(context(),scope)
  function room(){
    const key=M.key(scope)
    if(!rooms.has(key))rooms.set(key,{scope,draft:'',messages:[],pairs:[],expanded:new Set()})
    return rooms.get(key)
  }
  function resize(){
    input.style.height='auto'
    input.style.height=Math.min(input.scrollHeight,112)+'px'
  }
  function layout(){
    const v=window.visualViewport
    const shift=v&&v.scale===1&&document.activeElement===input?Math.max(0,innerHeight-v.height-v.offsetTop):0
    const style=document.documentElement.style
    style.setProperty('--cue-bottom',Math.round(shift)+'px')
    style.setProperty('--cue-height',bar.offsetHeight+'px')
    style.setProperty('--cue-header',document.querySelector('.topline').offsetHeight+'px')
  }
  new ResizeObserver(layout).observe(bar)
  new ResizeObserver(layout).observe(document.querySelector('.topline'))
  window.visualViewport?.addEventListener('resize',layout)
  window.visualViewport?.addEventListener('scroll',layout)
  window.addEventListener('resize',resize)
  input.addEventListener('focus',layout)
  input.addEventListener('blur',layout)
  function buttons(){
    send.disabled=!input.value.trim()||dictation.active()
  }
  send.append(glyph('send'))
  function setValue(text){
    if(text!==input.value)input.value=text
    room().draft=text
    resize()
  }
  function votes(el,confirm,decline){
    const row=node('div','cue-votes')
    row.append(button('是','',confirm,'cue-yes'),button('否','',decline))
    el.append(row)
  }
  // Keep focus and scroll position during a refresh. Resolve the current
  // record by ID on click, even if an older row has the same visible label.
  function replaceList(el,content){
    const current=el.firstChild
    if(current?.isEqualNode(content))return
    const focused=el.contains(document.activeElement)&&document.activeElement.dataset.ref
    const y=el.scrollTop
    el.replaceChildren(content)
    el.scrollTop=y
    if(focused)Array.from(el.querySelectorAll('button')).find(b=>b.dataset.ref===focused)?.focus({preventScroll:true})
  }
  function resume(target){
    const {task,missing}=M.scopeInfo(context(),target)
    if(missing)return
    peek=false
    if(task&&!rooms.get(M.key(target))?.messages.length)return inspect(task)
    select(target)
    open()
  }
  function railList(ctx){
    const list=node('div')
    const {pinned,recent,devices,shown}=M.shortcuts(ctx,rooms.values(),unread)
    function link(target,title,sub,icon,led){
      const id=M.key(target),owner=rooms.get(id)
      const hint=[unread.has(owner)?'新回报':owner?.draft?'草稿':'',sub].filter(Boolean).join(' · ')
      const b=button('','',()=>resume(target),'cue-shortcut')
      b.dataset.ref=id
      if(!panel.hidden&&id===M.key(scope))b.setAttribute('aria-current','true')
      b.append(typeof icon==='string'?glyph(icon):icon,env.label(title,hint))
      if(unread.has(owner))b.append(node('i','waiting-dot'))
      else if(led)b.append(node('i','led '+led))
      list.append(b)
    }
    if(!panel.hidden)link({},'整个团队',ctx.rows.length+' 台设备','tree')
    function group(title,targets,icon){
      if(!targets.length)return
      list.append(node('h3','',title))
      for(const target of targets){
        const {task,row,bot}=M.scopeInfo(ctx,target)
        if(!task&&!bot){if(panel.hidden)link(target,row.d.name,row.d.runtime,icon);else device(row);continue}
        link(target,task?.title||bot.name,task?row.d.name+' · '+task.label:row.d.name,icon)
      }
    }
    function device(r){
      const {d}=r
      const state=ctx.expired(d.id)||r.expired?'待刷新':d.link==='unknown'?'连接未确认':
        env.pending(d.id).includes('check')?'检查中':''
      const activity=r.running.length?r.running.length+' 项执行中':r.waiting.length?'等回复':
        r.role==='coordinator'?'主控':r.role==='service'?'只读':ctx.version(d)
      link({id:d.id},d.name,[d.runtime,state||activity].join(' · '),r.role==='service'?'house':'devices',state?'off':'on')
      if(scope.id===d.id)for(const bot of r.bots){
        const target={id:d.id,bot:bot.id}
        if(!shown.has(M.key(target)))link(target,bot.name,bot.role,env.face(bot.avatar))
      }
    }
    group('已置顶',panel.hidden?pinned.slice(0,3):pinned,'pin')
    group('最近对话',panel.hidden?recent.slice(0,Math.max(0,3-pinned.length)):recent,'activity')
    if(!panel.hidden){
      if(devices.length)list.append(node('h3','',devices.length===ctx.rows.length?'切换设备':'其他设备'))
      devices.forEach(device)
    }
    replaceList(rail,list)
  }
  function showRelated(){
    const visible=!toggle.hidden&&(split.matches?!collapsed:peek)
    const changed=(!related.hidden)!==visible
    related.hidden=!visible
    toggle.setAttribute('aria-expanded',String(visible))
    toggle.setAttribute('aria-label',visible?'收起相关工作':'查看相关工作')
    toggle.title=toggle.getAttribute('aria-label')
    toggle.replaceChildren(glyph('menu'),node('span','',visible&&!split.matches?'返回':'动态'))
    if(changed&&split.matches)resize()
  }
  toggle.onclick=()=>{
    if(split.matches)collapsed=!collapsed
    else peek=!peek
    showRelated()
  }
  split.addEventListener('change',()=>{peek=false;showRelated()})
  function sidebars(ctx){
    railList(ctx)
    if(panel.hidden)return
    const groups=M.relatedWork(ctx,scope,room().view)
    toggle.hidden=!groups.length
    if(!groups.length)peek=false
    showRelated()
    const list=node('div')
    for(const {title,rows} of groups){
      const heading=node('h3','',title)
      heading.append(node('span','',String(rows.length)))
      list.append(heading)
      const expanded=room().expanded.has(title)
      for(const {t,when,kind,device,partial} of expanded?rows:rows.slice(0,4)){
        if(device){
          const {d}=device
          const b=button('','',()=>resume({id:d.id}),'cue-work')
          b.dataset.ref='device-'+d.id
          const state=device.expired||ctx.expired(d.id)?'待刷新':d.link==='unknown'?'连接未确认':ctx.version(d)
          b.append(glyph('devices'),env.label(d.name,[d.runtime,state,partial?'负载需复核':''].filter(Boolean).join(' · ')),glyph('next'))
          list.append(b)
          continue
        }
        const target=M.focusTask(t),current=scope.task===t.id
        const b=button('','',()=>current?env.detail(target):resume(target),'cue-work')
        b.dataset.ref=t.id
        b.dataset.status=kind||t.status
        const state=kind==='done'?'成功':kind==='upcoming'?(t.job.source==='codex'?'预计':''):t.label
        const detail=[t.d.name,when?env.moment(when,ctx.now):'',current?'查看记录':state].filter(Boolean)
        b.append(glyph(({attention:'pulse',review:'inbox',waiting:'clock',running:'bolt',planned:'schedules',upcoming:'schedules',done:'done'})[b.dataset.status]||'records'),
          env.label(t.title,detail.join(' · ')),glyph('next'))
        list.append(b)
      }
      if(rows.length>4){
        const more=button(expanded?'收起':'另外 '+(rows.length-4)+' 项','',()=>{
          if(expanded)room().expanded.delete(title)
          else room().expanded.add(title)
          sidebars(context())
        },'cue-more')
        more.setAttribute('aria-expanded',String(expanded))
        more.dataset.ref='group-'+title
        list.append(more)
      }
    }
    replaceList(related,list)
  }
  const dictation=window.CueDictation.create({
    Recognition:window.SpeechRecognition||window.webkitSpeechRecognition,
    secure:window.isSecureContext,
    read:()=>({text:input.value,start:input.selectionStart,end:input.selectionEnd}),
    write:setValue,
    state(phase,message){
      const busy=phase!=='idle',listening=phase==='listening'
      input.readOnly=busy
      mic.setAttribute('aria-pressed',String(listening))
      mic.setAttribute('aria-label',busy?'结束听写':'语音输入')
      mic.title=mic.getAttribute('aria-label')
      mic.replaceChildren(glyph(busy?'stop':'mic'))
      voice.textContent=message
      if(phase==='permission')votes(voice,()=>dictation.allow(),()=>{dictation.cancel();voice.textContent='未启用浏览器听写。仍可使用键盘输入。'})
      if(listening)voice.prepend(node('span','cue-pulse'))
      buttons()
    }
  })
  function status(){
    const ctx=context(),info=M.scopeInfo(ctx,scope)
    const active=!!scope.id
    const title=info.name
    scopeButton.replaceChildren(glyph(active?'mention':'tree'),node('span','',title))
    scopeButton.title=title
    scopeButton.setAttribute('aria-label',active?'查看 '+title:'整个团队')
    resetButton.hidden=!active
    const issue=info.task?.status==='attention'||info.row&&M.issues(ctx,scope.id).length
    const hint=info.missing?'请重新选择':info.task?info.task.label:info.bot?info.bot.role:info.row?
      (ctx.expired(scope.id)||info.row.expired?'待刷新':info.row.d.runtime+' · '+ctx.version(info.row.d)):'由总调度协调'
    $('cueHint').textContent=hint
    input.placeholder=!active?'有想法？让团队一起上':issue?'问问原因，或说「帮我修一下」':'想了解什么，或需要做什么？'
    $('cueTitle').textContent=title
    $('cueSource').textContent=(ctx.example?'离线示例':live?'当前快照':'离线报告')+' · '+env.hm(ctx.snapshot.capturedAt)+(chat?' · 模型调用逐次确认':' · 本地问答')
    const receipts=M.receipts(ctx,scope)
    const latest=receipts.find(t=>['attention','waiting','review'].includes(t.status))
    const activity=$('cueBackground')
    const brief=latest?M.receiptText(latest)+(receipts.length>1?' · 共 '+receipts.length+' 条回执':''):''
    if(brief!==activity.textContent)activity.textContent=brief
    activity.hidden=!brief
    $('toChat').setAttribute('aria-pressed',String(!panel.hidden))
    $('toMap').setAttribute('aria-pressed',String(panel.hidden&&env.onMap()))
    sidebars(ctx)
    buttons()
  }
  function say(text,extras={}){
    return append(room(),text,extras)
  }
  function append(owner,text,extras={}){
    const messages=owner.messages
    const msg={text,...extras}
    messages.push(msg)
    if(messages.length>60)messages.splice(messages.findIndex(m=>!m.pending),1)
    return msg
  }
  function badge(){
    returnButton.hidden=!unread.size
    returnButton.textContent=unread.size?unread.size+' 个新回报':''
    railList(context())
  }
  returnButton.onclick=()=>{
    const first=unread.values().next().value
    if(first){select(first.scope);open()}
  }
  function report(owner,text,extras={}){
    if(rooms.get(M.key(owner.scope))!==owner)return
    append(owner,text,extras)
    const visible=owner===room()&&!panel.hidden&&!document.hidden
    if(visible){
      const atEnd=stream.scrollTop+stream.clientHeight>=stream.scrollHeight-12
      draw(atEnd&&!approval)
      if(atEnd&&!approval)return
    }
    unread.add(owner)
    badge()
  }
  function track(owner,cue,targets){
    if(routes.size>=100)routes.delete(routes.keys().next().value)
    const keys=targets.map(({d,b})=>d.id+':'+b.id)
    routes.set(cue,{owner,targets:new Set(keys),seen:new Map()})
  }
  async function inspectDevice(d){
    const owner=room()
    if(checks.has(d.id)){
      if(checks.get(d.id).has(owner))say('正在核对 '+d.name+'，稍后在这里回报。')
      else {checks.get(d.id).add(owner);say('已加入 '+d.name+' 的现有检查。')}
      open()
      return
    }
    say('收到，我去核对 '+d.name+' 的连接和服务状态。你可以继续问。')
    open()
    const watchers=new Set([owner])
    checks.set(d.id,watchers)
    let text
    try{
      const res=await fetch('/api/inspect',{method:'POST',headers:{'X-CueUp':'inspect','X-CueUp-Device':d.id},
        signal:AbortSignal.timeout(35000),redirect:'error',cache:'no-store'})
      if(!res.ok)throw Error()
      text=M.checked(d,await res.json(),env.checkError)
    }catch{text='没有拿到 '+d.name+' 这次检查的有效结果。请稍后再核对。'}
    if(checks.get(d.id)!==watchers)return
    checks.delete(d.id)
    for(const watcher of watchers)report(watcher,text)
    env.resync()
  }
  function reference(el,t){
    const ref=button(t.title+' · '+t.label,'tasks',()=>{
      if(scope.task!==t.id)return inspect(t)
      close()
      env.task(t.id)
    },'cue-ref')
    el.append(ref)
  }
  function draw(bottom=true){
    if(panel.hidden)return
    const y=stream.scrollTop
    const expanded=!!stream.querySelector('.cue-approval details[open]')
    const ctx=context(),info=selected()
    stream.replaceChildren()
    const messages=room().messages
    if(!messages.length){
      const lead=node('div','cue-welcome')
      lead.append(env.logo(),node('h2','',scope.id?'关于'+info.name:'有想法？让团队一起上'))
      if(scope.id){
        lead.append(node('p','',M.snapshot(ctx,scope)))
        if(info.task)reference(lead,info.task)
        else if(!info.missing&&!info.bot)for(const t of M.issues(ctx,scope.id).filter(t=>!ctx.deferred(t)).slice(0,4))reference(lead,t)
      }else{
        const focus=M.relatedWork(ctx,scope)[0]
        const suggestion=focus?.rows[0]
        const first=suggestion?.t
        if(first){
          const timing=suggestion.when&&env.moment(suggestion.when,ctx.now)
          const state=suggestion.kind==='done'?timing+' 已成功':suggestion.kind==='upcoming'?'预计 '+timing+' 运行':
            ({review:'有了回复，等你验收',running:'正在执行',waiting:'还在等回复'})[first.status]||first.label
          lead.append(node('p','',first.d.name+'的「'+first.title+'」'+state+'。'),
            button(first.status==='attention'&&!timing?'查看原因':'查看这项工作','arrow',()=>inspect(first),'cue-ref'))
        }else lead.append(node('p','',ctx.rows.length?'可以问我「设备状态怎么样？」或「谁现在有空？」':'还没有可查看的设备。可以先回全景查看接入情况。'))
      }
      stream.append(lead)
    }
    for(const msg of messages){
      const row=node('div','cue-msg'+(msg.user?' cue-user':''))
      if(!msg.user){
        const author=node('div','cue-author',msg.model?'模型回复 · 仅供参考':'CueUp')
        author.prepend(env.logo())
        row.append(author)
      }
      row.append(node('p','',msg.text))
      if(msg.balance&&live)row.append(button('查看资源分配','tree',()=>env.showBalance(msg.balance),'cue-ref'))
      if(msg.pending)row.append(button('停止等待','stop',()=>{
        if(inflight?.message===msg){interrupt();draw(false)}
      },'cue-ref'))
      for(const id of msg.refs||[]){
        const t=ctx.items.find(x=>x.id===id)
        if(t)reference(row,t)
      }
      stream.append(row)
    }
    if(approval){
      const a=approval,box=node('div','cue-approval')
      box.append(node('strong','',a.label))
      if(a.preview){
        const details=node('details')
        details.open=expanded
        details.append(node('summary','','核对本次内容'),node('p','',a.preview))
        box.append(details)
      }
      votes(box,()=>decide(a,true),()=>decide(a,false))
      stream.append(box)
    }
    stream.scrollTop=bottom?stream.scrollHeight:y
    if(bottom&&unread.delete(room()))badge()
  }
  function open(){
    peek=false
    room().visit=++visit
    if(panel.hidden){
      origin={y:window.scrollY,tab:env.getData().tab}
      panel.hidden=false
      document.body.classList.add('cue-talking')
      document.querySelector('#desktop main').inert=true
    }
    status();draw()
  }
  function close(){
    if(panel.hidden)return
    dictation.cancel()
    dismiss()
    panel.hidden=true
    peek=false
    document.body.classList.remove('cue-talking')
    document.querySelector('#desktop main').inert=false
    if(origin?.tab===env.getData().tab)window.scrollTo(0,origin.y)
    resize()
    status()
  }
  function interrupt(){
    if(!inflight)return
    const {controller,message}=inflight
    inflight=null
    controller.abort()
    Object.assign(message,{pending:false,text:'已停止等待模型。已发送的请求可能仍会完成，后台任务不受影响。'})
  }
  function dismiss(){
    if(!approval)return
    approval=null
    say('上一项确认已失效。')
  }
  function select(target={}){
    if(M.key(target)===M.key(scope))return
    dictation.cancel()
    dismiss()
    voice.replaceChildren()
    scope=target
    peek=false
    room().visit=++visit
    related.scrollTop=0
    setValue(room().draft)
    status();draw()
    env.mark()
  }
  function inspect(t){
    select(M.focusTask(t))
    const summary=M.snapshot(context(),scope)
    if(!room().messages.some(msg=>!msg.user&&msg.text===summary))say(summary,{refs:[t.id]})
    open()
  }
  function follow(tab,target){
    const changed=tab!==lastView
    const focus=tab+M.key(target)
    if(changed)close()
    if(focus!==lastFocus){
      lastFocus=focus
      if(tab!=='overview'||target.id||changed)select(target)
    }
    lastView=tab
  }
  function update(){
    const {tab,selected:id,expanded,snapshot}=env.getData()
    const ctx=context()
    let target={}
    if(tab==='tasks'&&env.active())target=M.focusTask(env.active())
    if(tab==='projects'){
      const t=ctx.items.find(t=>t.run?.id===id)
      if(t)target=M.focusTask(t)
    }
    if(tab==='devices'&&id)target={id}
    if(tab==='activity'){
      const entry=window.Desk.activityRows(snapshot).find(x=>x.id===id)
      if(entry)target={id:entry.device.id}
    }
    if(tab==='overview'&&!env.onMap()&&expanded)target={id:expanded}
    follow(tab,target)
    if(live&&routes.size)for(const t of ctx.items){
      const owner=M.routeReceipt(routes,t)
      if(owner)report(owner,M.receiptText(t),{refs:[t.id]})
    }
    if(approval?.kind==='handoff'&&M.plan(ctx,scope,approval.prompt).plan?.stamp!==approval.plan.stamp){
      dismiss();draw()
    }
    if(selected().missing)dictation.cancel()
    status()
    if(!panel.hidden&&!room().messages.length&&!approval)draw(false)
  }
  async function askModel(query){
    const owner=room(),controller=new AbortController()
    const message=say('正在等模型回复。可以继续查设备、问进度或准备任务。',{pending:true})
    const request=inflight={owner,controller,message}
    const timer=setTimeout(()=>controller.abort(),50000)
    draw()
    try{
      const result=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json','X-CueUp':'confirm-chat'},
        body:JSON.stringify(query),signal:controller.signal,redirect:'error',cache:'no-store'})
      if(!result.ok)throw Error()
      const {answer}=await result.json()
      if(inflight!==request)return
      if(typeof answer!=='string'||!answer.trim()||answer.length>24000)throw Error()
      owner.pairs.push({question:query.question.slice(0,800),answer:answer.slice(0,1200)})
      owner.pairs=owner.pairs.slice(-3)
      Object.assign(message,{text:answer,model:true})
    }catch{
      if(inflight===request){
        message.text='未能取得回复。请检查管理机的模型连接。本次未重试。'
        if(owner===room()&&!owner.draft&&!dictation.active()&&!approval&&!composing)setValue(query.question)
      }
    }finally{
      clearTimeout(timer)
      if(inflight===request){
        inflight=null
        message.pending=false
        if(owner===room()){
          const atEnd=stream.scrollTop+stream.clientHeight>=stream.scrollHeight-12
          buttons();draw(atEnd&&!approval)
        }
      }
    }
  }
  function decide(a,yes){
    if(approval!==a||dictation.active())return
    approval=null
    if(!yes){say('已取消，没有发出请求。');draw();return}
    if(a.expires<Date.now()||a.key!==M.key(scope)||(a.kind!=='clear'&&selected().missing)){
      say('确认已过期或来源已变化，请重新核对。');draw();return
    }
    if(a.kind==='clear'){
      if(inflight?.owner===room())interrupt()
      unread.delete(room());badge()
      for(const [id,watch] of routes)if(watch.owner===room())routes.delete(id)
      rooms.delete(M.key(scope));setValue('');status();draw();return
    }
    if(a.kind==='model')return askModel(a.query)
    const next=M.plan(context(),scope,a.prompt).plan
    if(!next||next.stamp!==a.plan.stamp){say('工作状态或授权已变化，请重新核对。');draw();return}
    say('已带入任务单，尚未派发。执行前仍需在管理机逐次确认。')
    draw()
    const owner=room()
    env.compose(next.preferred,next.body,next.project,next.origin,null,(cue,targets)=>track(owner,cue,targets))
  }
  function submit(){
    if(dictation.active()||composing)return
    const text=input.value.trim()
    if(!text)return
    const destination=window.CueNavigation.command(text)
    if(destination){
      dismiss();setValue('');voice.replaceChildren()
      buttons()
      env.navigate(destination)
      return
    }
    const ctx=context()
    const dest=M.resolve(ctx,scope,text)
    if(dest.error){voice.textContent=dest.error;return}
    const suggestion=env.recommend?.(text,ctx.items.find(t=>t.id===dest.scope.task)?.project)
    const response=suggestion?{text:suggestion.text||suggestion,balance:suggestion.balance,view:''}:M.answer({...ctx,inspecting:[...checks.keys()]},dest.scope,text)
    if(response.model&&inflight){
      voice.textContent='模型仍在回答上一条问题。已保留草稿，期间可以查询状态或准备任务。'
      return
    }
    dismiss()
    setValue('')
    if(response.inspect){
      room().view=''
      voice.replaceChildren()
      say(text,{user:true})
      inspectDevice(response.inspect)
      return
    }
    select(response.target||dest.scope)
    room().view=response.view
    related.scrollTop=0
    voice.replaceChildren()
    say(text,{user:true})
    if(response.model){
      if(chat){
        const query={question:text,context:M.snapshot(ctx,scope).slice(0,1500),history:room().pairs.slice()}
        const preview=[text,query.context,...query.history.map(t=>t.question+'\n'+t.answer)].join('\n\n')
        const history=query.history.length?'和最近 '+query.history.length+' 轮模型问答':''
        approval={kind:'model',query,preview,label:'将问题、当前摘要'+history+'发给已配置的模型服务吗？可能产生费用。'}
      }else say('当前仅使用快照问答。可以问「哪些设备有异常」或「下一项计划是什么」。自由问答需要管理机启用对话模型。')
    }else if(response.plan){
      say('收到。我先准备任务单，核对后再交给工作机。')
      approval={kind:'handoff',plan:response.plan,preview:response.body,label:response.text,prompt:text}
    }else say(response.text,{refs:response.refs,balance:response.balance})
    if(approval)Object.assign(approval,{key:M.key(scope),expires:Date.now()+120000})
    open()
  }
  function reset(){
    dictation.cancel();interrupt();approval=null
    close();rooms.clear();checks.clear();routes.clear();unread.clear();badge();scope={};lastView=lastFocus=''
    setValue('');voice.replaceChildren();rail.replaceChildren();related.replaceChildren()
    collapsed=false;visit=0
  }
  input.oninput=()=>{
    if(dictation.active())return
    if(approval){dismiss();draw()}
    const changed=!!room().draft!==!!input.value
    room().draft=input.value
    if(changed)railList(context())
    voice.replaceChildren()
    resize();buttons()
  }
  input.oncompositionstart=()=>{composing=true}
  input.oncompositionend=()=>{composing=false}
  input.onkeydown=e=>{
    if(e.key==='Enter'&&!e.isComposing&&!composing&&e.keyCode!==229&&!e.shiftKey&&!matchMedia('(pointer:coarse)').matches){
      e.preventDefault()
      if(!e.repeat)submit()
    }
  }
  send.onclick=submit
  mic.onclick=()=>{if(approval){dismiss();draw()}dictation.start()}
  resetButton.append(glyph('close'))
  resetButton.onclick=()=>{select({});env.clear()}
  scopeButton.onclick=()=>scope.id&&!selected().missing?env.detail(scope):open()
  $('toMap').prepend(glyph('tree'))
  $('toChat').prepend(glyph('activity'))
  $('toMap').onclick=()=>{close();env.map();status()}
  $('toChat').onclick=open
  $('cueBack').append(glyph('back'))
  $('cueBack').onclick=close
  $('cueClear').onclick=()=>{
    dictation.cancel()
    peek=false;showRelated()
    approval={kind:'clear',label:'清空当前对象的对话和草稿吗？',key:M.key(scope),expires:Date.now()+120000}
    buttons();draw()
  }
  mic.append(glyph('mic'))
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden){
      dictation.cancel()
      if(approval){dismiss();draw(false)}
    }else {buttons();draw(false)}
  })
  window.addEventListener('pagehide',()=>{dictation.cancel();interrupt();dismiss()})
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&!e.isComposing&&!document.querySelector('dialog[open]')){
      if(!$('workspaceNav').hidden&&$('side').contains(e.target))return
      if(dictation.active())dictation.cancel()
      else if(!panel.hidden&&document.body.classList.contains('side-open'))return
      else if(peek){peek=false;showRelated()}
      else if(!panel.hidden)close()
      else return
      e.stopImmediatePropagation()
    }
  },true)
  return {update,select,inspect,close,reset,scope:()=>scope,active:()=>!panel.hidden,
    focusWork:t=>follow('tasks',t?M.focusTask(t):{})}
}
