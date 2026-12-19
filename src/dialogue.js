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
  let scope={},approval=null,inflight=null,composing=false,lastView='',lastFocus='',origin=null
  const selected=()=>M.scopeInfo(context(),scope)
  function room(){
    const key=M.key(scope)
    if(!rooms.has(key))rooms.set(key,{scope,draft:'',messages:[],pairs:[]})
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
        else for(const t of M.issues(ctx,scope.id).slice(0,4))reference(lead,t)
      }else{
        const issues=M.issues(ctx)
        lead.append(node('p','',ctx.rows.length+' 台设备 · '+issues.length+' 项工作需关注。可以问「今天完成了什么？」或「谁现在有空？」'))
        for(const t of issues.slice(0,3))lead.append(button(t.d.name+' · '+t.title,'next',()=>inspect(t),'cue-ref'))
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
    document.body.classList.remove('cue-talking')
    document.querySelector('#desktop main').inert=false
    if(origin?.tab===env.getData().tab)window.scrollTo(0,origin.y)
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
      rooms.delete(M.key(scope));setValue('');buttons();draw();return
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
    const ctx=context()
    const dest=M.resolve(ctx,scope,text)
    if(dest.error){voice.textContent=dest.error;return}
    const response=M.answer({...ctx,inspecting:[...checks.keys()]},dest.scope,text)
    if(response.model&&inflight){
      voice.textContent='模型仍在回答上一条问题。已保留草稿，期间可以查询状态或准备任务。'
      return
    }
    dismiss()
    setValue('')
    if(response.inspect){
      voice.replaceChildren()
      say(text,{user:true})
      inspectDevice(response.inspect)
      return
    }
    select(response.target||dest.scope)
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
    }else say(response.text,{refs:response.refs})
    if(approval)Object.assign(approval,{key:M.key(scope),expires:Date.now()+120000})
    open()
  }
  function reset(){
    dictation.cancel();interrupt();approval=null
    close();rooms.clear();checks.clear();routes.clear();unread.clear();badge();scope={};lastView=lastFocus=''
    setValue('');voice.replaceChildren()
  }
  input.oninput=()=>{
    if(dictation.active())return
    if(approval){dismiss();draw()}
    room().draft=input.value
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
      if(dictation.active())dictation.cancel()
      else if(!panel.hidden)close()
      else return
      e.stopImmediatePropagation()
    }
  },true)
  return {update,select,inspect,close,reset,scope:()=>scope,active:()=>!panel.hidden,
    focusWork:t=>follow('tasks',t?M.focusTask(t):{})}
}
