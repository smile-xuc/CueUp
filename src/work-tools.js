// All editing below is in-page. Only GET /api/space/<key> can read file counts.
;window.CueWorkTools=function(env,ctx){
  'use strict'
  const {node,button,tool,glyph,live,exact,toast}=env
  const O=window.CueOrganizer,M=window.CueTaskModel
  const $=id=>document.getElementById(id)
  const modal=$('workTools')
  const threads=new Map()
  const key='cueup.notice.v1.'
  const notices=Object.create(null)
  let timer,drag='',view=O.layout(ctx.saved),popupId=''
  const help=text=>node('p','help',text)
  function panel(title,icon,t){
    const head=node('div','dialog-bar'),body=node('div','dialog-body')
    const name=node('h2','',title);name.id='toolTitle'
    head.append(glyph(icon),name,tool('关闭','close',()=>modal.close()))
    if(t)body.append(node('strong','work-title',t.title+' · '+t.d.name))
    modal.replaceChildren(head,body)
    if(!modal.open)modal.showModal()
    popupId=t?.id||''
    return body
  }
  function save(id,r){
    if(JSON.stringify(notices[id])===JSON.stringify(r))return
    notices[id]=r
    if(live)try{localStorage.setItem(key+id,JSON.stringify(r))}catch{toast('提醒仅本页有效')}
  }
  function sync(){
    clearTimeout(timer)
    const time=Date.now()
    let next=Infinity
    for(const t of ctx.items()){
      let prior=notices[t.id]
      if(live&&!prior)try{prior=JSON.parse(localStorage.getItem(key+t.id))}catch{}
      const r=O.sync(prior,t,time)
      save(t.id,r)
      if(r.until)next=Math.min(next,r.until)
    }
    if(modal.open&&popupId&&!ctx.items().some(t=>t.id===popupId))modal.close()
    if(isFinite(next))timer=setTimeout(env.render,Math.min(2147483647,Math.max(10,next-time+5)))
  }
  const wakeDue=()=>{if(!document.hidden&&ctx.items().some(t=>notices[t.id]?.until&&notices[t.id].until<=Date.now()))env.render()}
  document.addEventListener('visibilitychange',wakeDue)
  window.addEventListener('focus',wakeDue)
  if(live)window.addEventListener('storage',e=>{
    if(!e.key?.startsWith(key))return
    const id=e.key.slice(key.length)
    if(!O.id(id)||!ctx.items().some(t=>t.id===id))return
    try{
      const r=O.record(JSON.parse(e.newValue))
      if(r&&r.stamp===notices[id]?.stamp){notices[id]=r;env.render()}
    }catch{}
  })
  const buckets=()=>O.buckets(ctx.items(),notices)
  function read(t,unread=false,render=true){
    const r=notices[t.id]
    if(!r)return
    save(t.id,{...r,unread,remind:unread&&r.remind})
    if(render)env.render()
  }
  function readAll(){
    for(const t of buckets().unread)read(t,false,false)
    env.render()
  }
  function defer(t){
    const r=notices[t.id]
    function apply(until){
      if(!notices[t.id]||notices[t.id].stamp!==r.stamp){modal.close();toast('状态已更新，请重新核对');return}
      save(t.id,{...r,until,unread:!until,remind:!until})
      if(modal.open)modal.close()
      env.render()
      toast(until?'提醒已暂缓至 '+exact(until):'已移回收件箱')
    }
    if(r.until)return apply(0)
    const body=panel('暂缓提醒','clock',t)
    const choices=node('div','work-buttons')
    const tomorrow=()=>{const d=new Date();d.setDate(d.getDate()+1);d.setHours(9,0,0,0);return d.getTime()}
    for(const [name,min] of [['15 分钟',15],['1 小时',60],['明早 9 点',0]]){
      choices.append(button(name,'',()=>apply(min?Date.now()+min*60000:tomorrow()),'action'))
    }
    const date=node('input');date.type='datetime-local';date.setAttribute('aria-label','提醒时间')
    const note=help('按本机时间提醒。新异常或待验收回复将提前唤醒。暂缓不改变远端执行。')
    const bar=node('div','work-buttons')
    bar.append(date,button('设定时间','check',()=>{
      const when=Date.parse(date.value)
      if(!Number.isFinite(when)||when<=Date.now()){note.textContent='请选择未来的时间';return}
      apply(when)
    },'launch'))
    body.append(choices,bar,note)
  }
  function addText(t,text){
    const next=[ctx.drafts.get(t.id),text.trim()].filter(Boolean).join('\n\n')
    if(next.length>1600){toast('超过 1600 字，请先缩短内容');return}
    ctx.drafts.set(t.id,next);modal.close();ctx.paint()
    const field=Array.from(document.querySelectorAll('.follow-draft')).find(f=>f.dataset.key===t.id)
    if(field){field.closest('details').open=true;field.focus()}
  }
  function reference(t){
    const body=panel('引用其他任务','copy',t)
    const options=ctx.items().filter(x=>x.id!==t.id&&!x.ambiguous)
    const select=node('select'),sample=node('textarea')
    select.setAttribute('aria-label','引用来源')
    sample.setAttribute('aria-label','引用内容')
    sample.maxLength=1500;sample.rows=5
    for(const x of options)select.add(new Option(x.title+' · '+x.d.name,x.id))
    if(!options.length){body.append(help('没有其他可引用的任务。'));return}
    select.onchange=()=>{sample.value=O.reference(options[select.selectedIndex])}
    select.onchange()
    body.append(select,sample,help('仅引用可见的结果摘要和来源。请先核对，可手动补充结论。'),
      button('加入跟进草稿','plus',()=>{if(sample.value.trim())addText(t,'引用资料\n'+sample.value)},'launch'))
  }
  function canThread(t){return t.run?.context&&t.run.state==='review'}
  function branch(t){
    const body=panel('旁支讨论','tree',t)
    const session=threads.get(t.id)||{messages:[],draft:''}
    threads.set(t.id,session)
    const list=node('div','work-notes')
    const input=node('textarea');input.rows=3;input.maxLength=1200;input.autocomplete='off'
    input.placeholder='单独讨论一个问题，不改动主任务的草稿…'
    input.setAttribute('aria-label','旁支笔记');input.value=session.draft
    input.oninput=()=>{session.draft=input.value}
    function log(){
      list.replaceChildren()
      for(const text of session.messages){
        const item=node('div','work-note')
        item.append(node('p','',text),button('引用到主任务','arrow',()=>addText(t,'旁支结论\n'+text),'action'))
        list.append(item)
      }
    }
    log()
    const bar=node('div','work-buttons')
    bar.append(button('留在旁支','plus',()=>{
      if(!input.value.trim())return
      session.messages.push(input.value.trim());session.draft=input.value='';log();input.focus()
    },'action'))
    bar.append(button('交给 Bot 讨论','bot',()=>{
      const draft=input.value.trim()||session.messages.at(-1)
      if(!draft){input.focus();return}
      modal.close()
      env.prepare(t,'旁支问题\n'+draft,canThread(t)?'branch':null)
    },'launch'))
    body.append(help('笔记仅保留在本页。交给 Bot 时用输入框或最后一条笔记新开会话，不自动传入主线聊天。'),list,input,bar)
    input.focus()
  }
  function command(name,icon,cmd){
    if(env.installed)cmd=cmd.replace(/^cueup /,'~/.local/share/CueUp/cueup ')
    const row=button(name,icon,async()=>{
      try{await navigator.clipboard.writeText(cmd);toast('已复制，需在管理机终端执行')}
      catch{const range=document.createRange();range.selectNodeContents(code);getSelection().removeAllRanges();getSelection().addRange(range)}
    },'work-cmd')
    const code=node('code','',cmd)
    row.append(code,glyph('copy'));return row
  }
  async function space(t){
    const body=panel('任务空间','group',t)
    const status=help('读取文件统计…')
    body.append(help('点击复制命令。在管理机终端手动启用独立目录和浏览器配置。终端使用当前用户权限。'),status)
    for(const [name,icon,action] of [['终端','bolt','terminal'],['浏览器','max','browser'],['工作文件','group','files'],['交付物','done','outputs']]){
      body.append(command(name,icon,'cueup space '+t.id+' '+action))
    }
    const c=t.run?.context
    if(c?.detached){
      body.append(help('结果完成后最多保留 10 分钟。取回中断可用原批次号重试，终端确认收到后停止保留。'),command('取回结果','inbox','cueup follow '+c.batch))
    }
    if(!live){status.textContent='离线示例，不会创建目录。';return}
    body.append(help('cueup 代表已安装的管理机 CLI。请勿在其他设备上运行。'))
    try{
      const response=await fetch('/api/space/'+t.id,{headers:{'X-CueUp':'status'},cache:'no-store'})
      if(!response.ok)throw Error()
      const result=await response.json()
      status.textContent=['files','outputs'].map((k,i)=>(i?'交付物 ':'工作文件 ')+result[k].count+' 项 · '+result[k].bytes+' B').join('　')
    }catch{status.textContent='未找到可读取的空间。首次使用工具时会自动创建。'}
  }
  function decorate(t,tools,body){
    const r=notices[t.id]
    const clock=tool(r.until?'立即唤醒':'暂缓提醒','clock',()=>defer(t))
    clock.setAttribute('aria-pressed',String(!!r.until))
    tools.append(clock,tool('在新窗口打开','max',()=>openWindow(t)))
    if(r.until)body.append(button('暂缓至 '+exact(r.until)+' · 立即唤醒','clock',()=>defer(t),'action'))
    const c=t.run?.context
    if(c)body.append(node('h3','task-subhead',({branch:'旁支',run:'独立会话',resume:'接续'})[c.kind]+' · 批次 '+c.batch.slice(0,6)))
    const card=O.acceptance(t,ctx.items())
    if(card){
      const box=node('section','batch-check')
      box.append(node('h3','task-subhead','批次验收 · '+card.reported+'/'+card.expected),node('strong','',card.label))
      for(const item of card.rows){
        const row=node('p')
        row.append(node('span','',item.name),node('span','',[item.version,({pass:'自报通过',fail:'未通过',missing:'缺检查报告',waiting:'待回执'})[item.state]].filter(Boolean).join(' · ')))
        box.append(row)
      }
      box.append(help('只汇总本批助手的报告。验收前请核对原始结果。'))
      body.append(box)
    }
    if(c?.comparison)body.append(help(({same:'本批次回复文字相同。',different:'本批次回复有差异。',partial:'本批次有目标结果未明，避免重复派单。'})[c.comparison]+'原文请在派单端核对。'))
    if(c?.detached&&live)body.append(command('取回后台结果','inbox','cueup follow '+c.batch))
    const peers=O.related(t,ctx.items())
    for(const other of peers){
      const compare=other.run?.context&&c?.batch===other.run.context.batch
      const b=button('','',()=>ctx.compare(t,other),'peer-task')
      b.append(glyph('split'),env.label(other.title,other.d.name+' · '+other.label),node('small','',compare?'对照':'关联'))
      body.append(b)
    }
    if(t.ambiguous||!live&&!ctx.data().example)return
    const bar=node('div','work-buttons compact')
    bar.append(button('旁支讨论','tree',()=>branch(t),'action'),button('引用结果','copy',()=>reference(t),'action'),button('任务空间','group',()=>space(t),'action'))
    if(canThread(t)&&!peers.some(p=>p.run?.context?.kind==='resume'&&'cli-'+p.run.context.parent===t.run.id)){
      bar.prepend(button('接续会话','bot',()=>env.prepare(t,ctx.drafts.get(t.id)||'','resume'),'action'))
    }
    body.append(bar)
  }
  function openWindow(t){
    if(!live&&!ctx.data().example){toast('请在新窗口中导入加密工作区');return}
    const suffix=M.key([Date.now(),crypto.getRandomValues(new Uint32Array(2))])
    window.open('#tasks~'+t.id+'~'+suffix,'_blank','noopener,popup,width=1160,height=820')
  }
  function dragHandle(el,id){
    el.draggable=true
    el.ondragstart=e=>{drag=id;e.dataTransfer.setData('text/plain',id);e.dataTransfer.effectAllowed='move'}
    el.ondragend=()=>{drag='';clearDrop()}
  }
  function clearDrop(){
    for(const el of document.querySelectorAll('#taskDesk [data-drop]'))delete el.dataset.drop
  }
  function target(el,id,tab){
    function edge(e){
      const box=el.getBoundingClientRect()
      const x=(e.clientX-box.left)/box.width,y=(e.clientY-box.top)/box.height
      if(!tab&&Math.abs(y-.5)>Math.abs(x-.5))return y<.5?'top':'bottom'
      return x<.5?'left':'right'
    }
    el.ondragover=e=>{
      if(!drag||drag===id)return
      e.preventDefault();clearDrop();el.dataset.drop=edge(e)
    }
    el.ondragleave=e=>{if(!el.contains(e.relatedTarget))delete el.dataset.drop}
    el.ondrop=e=>{
      if(!drag||drag===id||!ctx.items().some(t=>t.id===drag))return
      e.preventDefault()
      const side=edge(e),s=ctx.state()
      clearDrop()
      if(tab)O.move(s,drag,id,side==='right')
      else{
        view.axis=['top','bottom'].includes(side)?'y':'x'
        const first=['top','left'].includes(side)
        s.anchor=''
        M.activate(s,first?drag:id);M.split(s,first?id:drag)
        $('taskDesk').classList.remove('queue-open')
      }
      drag='';ctx.paint()
    }
  }
  function divider(panes){
    panes.classList.toggle('vertical',view.axis==='y')
    if(!panes.classList.contains('split'))return
    const vertical=view.axis==='y',bar=node('div','work-divider')
    bar.tabIndex=0;bar.setAttribute('role','separator');bar.setAttribute('aria-label','调整分栏')
    bar.setAttribute('aria-orientation',vertical?'horizontal':'vertical')
    bar.setAttribute('aria-valuemin','30');bar.setAttribute('aria-valuemax','70')
    function resize(value){
      view.ratio=Math.max(30,Math.min(70,Math.round(value)))
      panes.style.setProperty('--split',view.ratio+'%')
      bar.setAttribute('aria-valuenow',String(view.ratio))
    }
    bar.onpointerdown=e=>bar.setPointerCapture(e.pointerId)
    bar.onpointermove=e=>{
      if(!bar.hasPointerCapture(e.pointerId))return
      const b=panes.getBoundingClientRect()
      resize(100*(vertical?(e.clientY-b.top)/b.height:(e.clientX-b.left)/b.width))
    }
    bar.onlostpointercapture=ctx.save
    bar.ondblclick=()=>{resize(50);ctx.save()}
    bar.onkeydown=e=>{
      if(!e.key.startsWith('Arrow'))return
      e.preventDefault();resize(view.ratio+(['ArrowLeft','ArrowUp'].includes(e.key)?-5:5));ctx.save()
    }
    resize(view.ratio)
    panes.firstChild.after(bar)
  }
  function workspace(){
    const body=panel('工作区布局与恢复','table')
    const bar=node('div','work-buttons')
    for(const [axis,name] of [['x','左右分栏'],['y','上下分栏']]){
      bar.append(button(name,'split',()=>{
        view.axis=axis;modal.close()
        if(ctx.state()?.anchor)ctx.paint();else ctx.split()
      },'action'))
    }
    const active=ctx.items().find(t=>t.id===ctx.state()?.active)
    if(active)bar.append(button('新窗口','max',()=>openWindow(active),'action'))
    body.append(bar,help('桌面可拖动标签换序，拖到任务边缘分栏。双击分隔线可恢复等分。'),
      node('h3','','跨设备恢复'),help('加密文件含当前快照、标签、分栏、工作组和提醒。草稿、对话、执行权限与本地目录不随文件转移。仅交给可信设备。'))
    if(!crypto.subtle){body.append(help('请在 localhost 或本地文件中使用加密恢复。'));return}
    const phrase=node('input')
    phrase.type='password';phrase.autocomplete='new-password';phrase.maxLength=256
    phrase.placeholder='单独的传输口令，至少 10 个字符';phrase.setAttribute('aria-label','传输口令')
    const file=node('input');file.type='file';file.accept='.cueup';file.hidden=true
    const note=help(live?'本机只恢复可匹配任务的布局和提醒，保留当前实时数据。':'导入后进入只读快照，会替换当前页面及草稿。')
    const controls=node('div','work-buttons')
    const run=async fn=>{
      if(phrase.value.trim().length<10){note.textContent='请输入至少 10 个字符。';phrase.focus();return}
      for(const b of controls.children)b.disabled=true
      try{await fn(phrase.value)}
      catch{note.textContent='操作失败。请检查传输口令、文件内容和大小。'}
      finally{phrase.value='';file.value='';for(const b of controls.children)b.disabled=false}
    }
    const download=button('导出加密文件','arrow',()=>run(async password=>{
      const data=O.pack(ctx.state(),ctx.items(),notices,view,ctx.data().snapshot)
      const bytes=await O.seal(data,password)
      const a=node('a')
      a.download='CueUp.cueup';a.href=URL.createObjectURL(new Blob([bytes]))
      a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000)
      modal.close()
    }),'action')
    download.disabled=!ctx.items().length
    file.onchange=()=>{
      const f=file.files[0]
      if(!f)return
      run(async password=>{
        if(f.size>1048628)throw Error('size')
        const data=await O.unseal(new Uint8Array(await f.arrayBuffer()),password)
        const db=window.Desk.display(data.snapshot)
        const rows=live?ctx.items():M.collect(db,Date.parse(db.capturedAt))
        const state=M.restore(data.state,rows)
        if(!rows.length||live&&data.state.tabs.length&&!state.tabs.length){note.textContent='没有匹配的任务，请在离线报告中恢复。';return}
        const records=rows.map(t=>[t.id,O.record(data.notices?.[t.id])])
        if(!live)env.restoreOffline(db)
        view=O.layout(data.view)
        for(const [id,r] of records)if(r)save(id,r)
        modal.close();ctx.restore(state)
        toast('已恢复 '+state.tabs.length+' 个任务标签')
      })
    }
    controls.append(download,button('导入恢复','group',()=>file.click(),'launch'))
    body.append(phrase,file,controls,note)
  }
  $('workspaceTools').append(glyph('table'))
  $('workspaceTools').onclick=workspace
  modal.addEventListener('close',()=>{if(!modal.open){modal.replaceChildren();popupId=''}})
  function reset(){
    modal.close();threads.clear();clearTimeout(timer)
    for(const id of Object.keys(notices))delete notices[id]
    view=O.layout(null)
  }
  return {sync,reset,buckets,notice:t=>notices[t.id],read,readAll,defer,decorate,dragHandle,target,divider,
    view:()=>view,openWindow}
}
