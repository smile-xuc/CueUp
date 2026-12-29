// Suggestions never submit commands. Device names, program output and file contents
// are untrusted. Only local choices are retained and learning is opt-in.
;window.CueGuide=function(env){
  'use strict'
  const {live,getData,node,button,glyph,toast,exact}=env,M=window.CueGuideModel
  const $=id=>document.getElementById(id),modal=$('suggestions')
  const storage='cueup.advice.v1'
  const states={blocked:'不参与',verify:'待核实',wait:'等空闲',suggest:'可考虑'}
  const reasons={manager:'总调度保留交互和验收',observer:'仅观察，未授权执行',service:'服务设备不接计算任务',equipment:'缺少硬件读数，请核对采集权限',os:'目标系统不匹配',offline:'主助手不可用或状态已过期',stale:'刷新后再比较实时负载',tools:'目标工具链未齐，请核对项目依赖',browser:'尚未识别受支持的浏览器',scope:'需要单独核实执行环境并批准此类资源',reservation:'已有资源预留或预算不足',power:'使用电池，建议接通电源',pressure:'CPU 忙碌或可用内存不足',load:'尚未取得负载或可用内存',size:'内存总量不足',disk:'磁盘余量不足或未知',desktop:'请确认真实桌面无人操作',plans:'有正在运行或 15 分钟内开始的工作',match:'符合当前初筛条件，执行前仍需确认'}
  const kinds={browser:'浏览器验收',build:'Rust 构建',review:'代码审查',research:'资料整理',diagnose:'只读排查',agent:'日常助手任务',mac:'macOS · Rust 构建',windows:'Windows · 浏览器真机验证',linux:'Linux · 轻量检查',vm:'虚拟机工作',ci:'检查项目与 CI',models:'仅局域网推理',write:'对外写入与发布'}
  const pages={suggest:'工作去向',balance:'Balance',ci:'项目与 CI',devices:'设备能力',routine:'巡检',log:'协作日志',prefs:'偏好'}
  let page='suggest',kind='agent',project='',selected='',ci=null,ciTarget='',state={},nearby,content,menu
  let compareCloud=false,selection=0
  const empty=()=>({learn:false,items:[],saved:{},muted:{},idle:{}})
  function read(){
    if(!live)return empty()
    try{
      const data=JSON.parse(localStorage.getItem(storage))
      if(data&&Array.isArray(data.items)&&data.items.every(x=>x&&Array.isArray(x.options))&&
        ['idle','saved','muted'].every(k=>data[k]&&typeof data[k]==='object'))return data
    }catch{}
    return empty()
  }
  state=read()
  const save=()=>{if(live)try{
    state.items=state.items.filter(x=>x.at<=Date.now()&&Date.now()-x.at<=30*86400000)
    localStorage.setItem(storage,JSON.stringify(state))}catch{toast('浏览器无法保存，选择只在本页有效')}}
  const data=()=>getData()
  const devices=()=>data().snapshot.devices
  const name=id=>devices().find(d=>d.id===id)?.name||'已移除的设备'
  const detail=id=>data().checks.get(id)
  const facts=id=>detail(id)?.equipment
  const fresh=e=>e&&Date.now()>=e.at&&Date.now()-e.at<=60000
  const rows=()=>live?data().guide?.choices:null
  const key=(p,k)=>window.CueTaskModel.key(['preference',p.trim(),k])
  function list(p,k,request=""){
    const preferred=p&&state.saved[key(p,k)]
    const systems=M.platforms(request)
    const offered=rows()?.[k]||[]
    const list=systems.length?offered.map(x=>systems.some(os=>facts(x.device)?.os!==os)
      ?{...x,decision:'blocked',reason:'os'}:x):offered
    return M.available({[k]:list},k,preferred,Date.now())
  }
  const amount=n=>Number.isFinite(n)?+(n/1024).toFixed(1)+' GiB':'未知'
  const btn=(label,fn,cls='action')=>button(label,'',fn,cls)
  const note=t=>node('p','guide-note',t)
  function item(title,text,extra){
    const el=node('div','guide-row'),desc=node('div')
    desc.append(node('strong','',title),note(text));el.append(desc)
    if(extra)el.append(extra)
    return el
  }
  function call(title,text){
    const el=node('div','guide-call')
    el.append(node('strong','',title),note(text));return el
  }
  function controls(...children){
    const el=node('div','guide-controls')
    el.append(...children);return el
  }
  function select(label,values,current,change){
    const s=node('select');s.setAttribute('aria-label',label)
    for(const [k,v] of Object.entries(values))s.add(new Option(v,k))
    s.value=current;s.onchange=()=>change(s.value);return s
  }
  function headline(d){
    const e=facts(d.id)
    if(d.node?.role==='service')return '家庭服务 · 仅检查可达性'
    if(!e)return live?'尚无读数 · 检查设备授权与连接':'离线快照不含实时硬件读数'
    return [e.chip||e.arch,e.cores?e.cores+' 核':null,amount(e.memory),fresh(e)&&!detail(d.id).equipmentFailed?'CPU '+(e.cpu==null?'未知':e.cpu+'%'):'负载待刷新'].filter(Boolean).join(' · ')
  }
  function summary(d){
    const row=balanceData().rows.find(x=>x.device===d.id)
    if(row?.disks.some(x=>x.purpose==='pressure'))return item('空间已低于预留量',headline(d),btn('查看分配',()=>open('balance')))
    return item('设备能力',headline(d),btn('查看',()=>open('devices',d.id)))
  }
  function hardware(){
    if(!devices().some(d=>d.id===selected))selected=devices()[0]?.id
    const pick=select('选择设备',Object.fromEntries(devices().map(d=>[d.id,d.name])),selected,v=>{selected=v;paint()})
    const top=controls(pick)
    if(live){
      top.append(btn('刷新设备',()=>env.refresh(selected)),btn('找附近设备',discover))
    }
    content.append(top)
    const device=devices().find(d=>d.id===selected)
    if(!device)return
    const e=facts(selected),s=detail(selected),role=device.node?.role
    if(s?.error==='identity')content.append(call('身份待核对','暂停使用这条绑定。请在管理机核实原连接，再决定是否重新配对。'))
    content.append(item(device.name+' · '+device.runtime,headline(device)))
    if(e){
      const recent=fresh(e)&&!s.equipmentFailed
      const info=[e.os,e.arch,e.threads&&e.threads+' 线程',e.gpu].filter(Boolean).join(' · ')
      const desc=role==='coordinator'?'保留交互编码、审查与验收':role==='observer'?'只观察 · 未开放执行权':
        e.os==='Windows'?'优先评估 Windows 界面、缩放与浏览器兼容性':
        e.memory&&e.memory<=8192?'优先轻量检查，保护前台体验':e.os==='macOS'?'可评估可信 macOS 构建与定时工作':'可评估轻量 Linux 验证'
      content.append(call(desc,info),item('已发现的工具',e.tools.join(' · ')||'未识别到常见工具'))
      content.append(item(recent?'当前余量':'上次读数 · 不参与实时决策',
        '可用内存估计 '+amount(e.available)+' · 磁盘 '+amount(e.disk)+' · '+(e.ac==null?'供电未知':e.ac?'外接电源':'电池供电')+' · '+(e.idle==null?'桌面占用未知':e.idle?'空闲至少两分钟':'近期有交互')))
      content.append(note(exact(new Date(e.at).toISOString())+' 采集。工具路径及系统信号不能证明项目已通过验证。'))
      if(live)content.append(item('CueUp Balance','比较工作机、外置盘和归档空间',btn('查看分配',()=>open('balance'))))
      const b=M.baseline(state.idle[selected]||[],e,Date.now())
      const on=Object.hasOwn(state.idle,selected)
      const body=b.recheck?'最近三个可比窗口均高于原中位数至少 10 个百分点，建议排查后台进程。':
        on?'已积累 '+b.count+' 个同供电窗口'+(b.median!=null?' · 空闲 CPU 中位数 '+b.median+'%':' · 至少需 8 个窗口'):'仅在已有刷新时记录本机浏览器内的空闲 CPU 样本，保留 14 天。'
      content.append(item('空闲基线',e.idle==null?'当前系统无法核实前台状态，不推断空闲。':body,e.idle!=null||on?btn(on?'停用并清除':'启用对照',()=>{if(on)delete state.idle[selected];else state.idle[selected]=[];save();sync();paint()}):null))
    }else if(live&&role!=='service')content.append(note(s?.equipmentFailed?'采集未完成。请检查 Python 3 是否可用。':'在私人设备清单启用 capabilities 并重启管理端。'))
    if(live){
      const help=node('details','guide-help')
      help.append(node('summary','','如何添加另一台电脑'),note('使用管理机的「配对设备」助手，选择已有可信 SSH 连接。核对系统与设备信息后再确认。首次配对只开放观察，不保存密码。没有可信连接时，仍可在本机选择项目做检查。'))
      content.append(help)
      if(nearby){
        content.append(item('附近的服务 · 未验证',nearby.note))
        for(const [key,label] of [['computers','SSH 广播'],['services','家庭服务']])for(const n of nearby[key]||[])content.append(item(n,label+' · 名称相同也需核实身份'))
      }
    }
  }
  async function discover(){
    if(!live||nearby?.busy)return
    nearby={busy:true,note:'正在短时浏览本地广播…'};paint()
    try{
      const reply=await fetch('/api/nearby',{method:'POST',headers:{'X-CueUp':'discover'},redirect:'error',signal:AbortSignal.timeout(5500)})
      if(!reply.ok)throw Error()
      const v=await reply.json()
      nearby={...v,note:v.partial?'部分发现服务不可用，可选用已有连接。':v.computers.length+v.services.length?'广播只用于辨认线索，不会自动连接。':'没有收到可显示的广播。没有广播不代表离线。'}
    }catch{nearby={note:'未完成查找，可检查本地网络权限或稍后重试。'}}
    if(page==='devices'&&modal.open)paint()
  }
  function modelPage(){
    const valid=(data().guide?.models||[]).filter(m=>fresh(facts(m.device))&&Date.now()-detail(m.device)?.modelsAt<=60000)
    const states={unloaded:'未加载',context:'上下文不足',untested:'需同类评测',quality:'质量未达标',memory:'余量不足',ready:'可预览',busy:'资源被占用'}
    if(!valid.length){
      content.append(call('暂时没有已核实的局域网模型','检查工作机许可、推理去向和服务状态。不会切换到云端或管理机。'))
      return
    }
    const type=select('模型任务',{summary:'短摘要',code:'代码审查',long:'长文摘要'},selected,v=>{selected=v;paint()})
    if(!type.value)type.value='summary'
    const costMode=select('成本对照',{local:'仅局域网',compare:'比较已录入的云端估价'},compareCloud?'compare':'local',v=>{compareCloud=v==='compare';paint()})
    content.append(controls(type,costMode))
    const options=valid.filter(m=>m.task===type.value),best=options.find(m=>m.state==='ready')
    content.append(call(best?'优先考虑 '+best.model+' · '+name(best.device):'当前没有合格模型','比较最近 30 天同类评测，至少 3 个样本、质量达 80 分后按延迟排序。容量与版本需在调用前重查。'))
    if(compareCloud)content.append(note('仅比较同币种每千次同类任务的估价，单位为分。云端质量和数据许可需另行评估，不向云端发送内容。'))
    for(const m of options){
      const decision=M.compareCost(m,compareCloud)
      const cost=decision==='unknown'?'暂无可比估价':decision==='local'?'仅使用本地候选':'本地 '+m.score.localCost+' / 云端 '+m.score.cloudCost+' · '+({checkCloud:'可评估云端方案',localLower:'本地估价更低',equal:'两者估价相同'})[decision]
      content.append(item(m.model+' · '+name(m.device),[states[m.state],m.context+' 上下文','显存 '+amount(m.vram),m.score&&m.score.quality+' 分 · '+m.score.latencyMs+' ms · '+m.score.samples+' 样本',m.state==='ready'&&cost].filter(Boolean).join(' · ')))
    }
  }
  function projectCI(){
    const input=node('input')
    input.type='file';input.multiple=true;input.accept='.json,.toml,.yml,.yaml,.lock';input.setAttribute('aria-label','选择项目清单与工作流')
    const trust=select('检查来源',{external:'公开 PR 或来源未知',trusted:'我已核实这个版本'},ciTarget||'external',v=>{ciTarget=v;paint()})
    content.append(controls(trust),note('选择 package.json、Cargo.toml、依赖锁或 GitHub Actions 的 YAML 文件。仅在此页面分析，文件不上传、不执行。'),input)
    const inspect=async source=>{
      const id=++selection
      let result
      try{
        const files=await source()
        if(!files.length||files.length>24||files.some(f=>!M.accepted.test(f.name)||f.size>262144))throw Error()
        result=M.inspect(await Promise.all(files.map(async f=>({name:f.name,text:await f.text()}))))
      }catch(e){if(e?.name==='AbortError')return;result={error:true}}
      if(selection!==id)return
      ciTarget='external';ci=result
      if(page==='ci')paint()
    }
    input.onchange=()=>{if(input.files.length)inspect(()=>[...input.files])}
    if(typeof window.showDirectoryPicker==='function')content.append(btn('选择项目文件夹',()=>inspect(async()=>M.scanFolder(await window.showDirectoryPicker({mode:'read'})))),
      note('只查看项目根目录中的支持清单和 .github/workflows 下的 YAML。不会递归读取源代码。'))
    if(ci?.error){content.append(note('未能读取清单或工作流。请单独选取 1 至 24 个支持的文件，每个不超过 256 KiB。'));return}
    if(!ci){content.append(call('先看已有覆盖','从现有工作流确认目标系统和版本，再决定是否需要额外设备。'));return}
    content.append(item('项目要求',[(ci.tools.join('、')||'工具待核实'),ci.nodes.length?'Node '+ci.nodes.join(' / '):'',ci.locks.length+' 份依赖锁'].filter(Boolean).join(' · ')))
    content.append(item('声明的检查环境',ci.workflows+' 份工作流 · '+(ci.targets.join('、')||'目标待核实')+' · 尚未核对实际结果'))
    for(const t of M.tips(ci))content.append(note(t))
    if(live&&ciTarget==='trusted'){
      for(const d of devices()){
        const equipment=facts(d.id)
        if(!equipment||detail(d.id)?.equipmentFailed||d.node?.role!=='worker')continue
        const missing=M.missingTools(ci,equipment)
        const reason=missing.length?'尚缺 '+missing.join('、'):'已发现相应工具，须核对版本与环境'
        const permit=data().guide?.resources?.[d.id]?.includes('build')
        content.append(item(d.name+' · '+equipment.os,[reason,!permit?'未授权构建':'需核实执行窗口'].join(' · '),btn('设备详情',()=>open('devices',d.id))))
      }
    }
    if(ciTarget!=='trusted')content.append(call('使用隔离的托管检查','不把来源未核实的代码分发到私人网络。'))
    else{
      for(const [target,k] of [['macOS','mac'],['Windows','windows'],['Linux','linux']]){
        if(ci.targets.includes(target))continue
        content.append(item('可补验 · '+target,'未在静态声明中发现这一目标，按项目实际需求选择。',btn('核对设备',()=>{kind=k;open('suggest')})))
      }
    }
    content.append(btn('清除本次分析',()=>{selection++;ci=null;ciTarget='';paint()}))
  }
  function routine(){
    const db=data().snapshot,r=M.overlaps(db,live?Date.now():Date.parse(db.capturedAt))
    content.append(call('先核对重复和忙碌时段',r.same.length+' 组同名计划 · 未来 24 小时有 '+r.peaks.length+' 组同机计划相距不超过 5 分钟。仅使用已知的下次时间。'))
    for(const g of r.same)content.append(item(g[0].name,g.map(x=>name(x.device)+' · '+x.source).join(' / ')+'。先核对账号、时区、来源和交付对象，再决定是否复用。'))
    for(const g of r.peaks)content.append(item(name(g[0].device)+' · '+exact(new Date(g[0].time).toISOString()),g.map(x=>x.name).join('、')+'。可评估错峰，保留原计划。'))
    if(live)content.append(btn('查看所有计划',()=>{modal.close();$('schedules').click()}))
  }
  function releaseNote(op){
    const proof={notStarted:'派出前已取消',lateExit:'超时后等到了原命令退出',commandExit:'原命令已异常退出',sessionEnded:'已核对会话结束及进程退出',reboot:'已核实设备在中断后重启'}
    if(op.releasedBy&&proof[op.releasedBy])return '占用已自动解除 · '+proof[op.releasedBy]+'。未重派，未标记成功。'
    if(op.recoverable)return '仍保留占用。协作巡检会在授权范围内核对结束证据，不会重复派单。'
    if(['unknown','expired','review'].includes(op.state))return '请先在原入口核实结束状态，再由管理机解除占用。'
    return ''
  }
  function log(){
    const names={held:'已预留',review:'待核对写入',unknown:'结果待核实',expired:'租约超时 · 保留占用',verified:'人工核实',stopped:'已确认停止',reply:'已回复'}
    const resource={device:'整机独占',agent:'助手',write:'独占写入',inference:'推理',desktop:'独占桌面',build:'构建',vm:'虚拟机'}
    const ops=data().guide?.operations
    content.append(call('共享资源与写入记录',ops?'只覆盖经过 CueUp 声明的资源。原生入口和未声明的外部操作无法强制互斥。':'未取得协调日志，不能推断资源空闲。'))
    if(!ops?.length)content.append(note('暂无可显示记录。'))
    for(const op of ops||[])content.append(item('#'+op.id+' · '+name(op.device)+' · '+resource[op.resource],[names[op.state],exact(new Date(op.at).toISOString()),releaseNote(op)].filter(Boolean).join(' · ')))
  }
  function prefs(){
    if(!live){content.append(note('离线模式不使用真实偏好。'));return}
    const on=node('input');on.type='checkbox';on.checked=state.learn
    const label=node('label','guide-controls')
    label.append(on,document.createTextNode('在此浏览器学习项目的设备选择'))
    on.onchange=()=>{state.learn=on.checked;if(!on.checked)state.items=[];save();paint()}
    content.append(label,note('默认关闭。只统计有多个合格选项时，你在生成任务单前主动改选的设备。30 天内至少 5 次且 80% 选择一致才建议记住。关闭后清空样本，保留明确偏好。'))
    content.append(item('可用于比较的选择',state.items.filter(x=>Date.now()-x.at<=30*86400000).length+' 次 · 不记录任务正文或项目名称。'))
    for(const [k,id] of Object.entries(state.saved))content.append(item('项目偏好 · '+k.slice(0,6),name(id)+' · 只影响同一项目和任务类别',btn('撤销',()=>{delete state.saved[k];save();paint()})))
    content.append(controls(btn('恢复被忽略的建议',()=>{state.muted={};save();toast('已恢复')}),btn('清空选择与偏好',()=>{state.items=[];state.saved={};state.muted={};save();paint()})))
  }
  function suggest(){
    const pick=select('工作类型',kinds,kind,v=>{kind=v;selected='';if(v==='ci')open('ci');else paint()})
    content.append(controls(pick))
    if(kind==='models'){modelPage();return}
    if(kind==='write'){content.append(call('先核对唯一写入者','发信、对外回复、签名与发布需明确写入范围、目标和单次授权。未核实上次结果时禁止重发。'),btn('查看协作日志',()=>open('log')));return}
    if(kind==='ci'){content.append(btn('分析本地文件',()=>open('ci')));return}
    if(!live){content.append(note('离线报告不参与真实调度，可在「项目与 CI」分析本地文件。'));return}
    const p=node('input');p.type='text';p.placeholder='项目（选填）';p.value=project;p.maxLength=24;p.setAttribute('aria-label','建议所属项目')
    p.onchange=()=>{project=p.value.trim();paint()}
    pick.parentNode.append(p,btn('刷新读数',()=>env.refresh('')))
    const result=list(project,kind),id=result.pick?.device
    if(!rows()){content.append(note('无法读取新建议，请检查本机服务和资源策略。'));return}
    content.append(call(id?'优先考虑 '+name(id):'当前没有通过初筛的设备',id?'按负载、即将开始的计划与可用资源比较。仍需核实工具版本和项目权限。':'请查看设备缺口或刷新读数。不会自动改派。'))
    for(const x of result.list){
      const e=facts(x.device)
      const a=data().candidates.find(c=>c.id===x.device)
      const text=[reasons[x.reason],a&&a.dueSoon>0?'15 分钟内 '+a.dueSoon+' 项计划':'',fresh(e)&&e.available!=null?'可用约 '+amount(e.available):''].filter(Boolean).join(' · ')
      content.append(item(name(x.device)+' · '+states[x.decision],text,btn('依据',()=>open('devices',x.device))))
    }
  }
  const modes={cache:'构建与缓存',stage:'批处理暂存',archive:'成品归档',private:'签名与隐私'}
  const volumes={home:'用户卷',external:'外置卷',data:'数据卷',network:'网络卷'}
  const purposes={cache:'非敏感缓存',stage:'就地处理待核验',archive:'归档待核验',workspace:'暂存备选',protect:'保留给本机',observe:'仅观察',pressure:'余量偏低',readonly:'只读'}
  const signals={service:'服务设备，不分配计算或存储',pending:'正在刷新，暂不比较',stale:'读数已过期，请刷新',offline:'连接待核实',unknown:'未取得硬件读数'}
  const steps={cache:'只放可重建、非敏感的产物。先确认目录不共享、可写且掉盘时能停建。',
    stage:'优先在素材所在的工作机处理，只回传结果。先核对数据访问权、工具链和传输耗时。',
    archive:'只考虑已验收的成品和复现说明。核对 NAS 配额和权限，完成校验与试恢复，并保留独立备份。',
    private:'密钥、签名、私人会话和活动数据库留在受保护的本机。核对加密和访问权限，排除共享目录。'}
  let preview={mode:'cache',gib:null},measurement,updateProjection
  const balanceData=(q=preview)=>M.placement(live?data().guide?.balance:null,q.mode,q.gib,Date.now())
  const diskName=x=>volumes[x.volume.kind]+'（'+amount(x.volume.total)+'）'
  function headlinePlan(plan,q){
    if(q.mode==='private')return '敏感资料保留在原设备'
    if(!plan.valid)return '请输入大于 0 且不超过 1,048,576 的 GiB 数值'
    if(!plan.current.length)return '暂无有效读数，请刷新设备'
    const best=plan.options[0]
    if(!best)return modes[q.mode]+'暂无合适的单卷，核对挂载、权限和预留量'
    const caution=q.mode==='stage'?(best.purpose==='workspace'?'仅作用户卷备选，先核对专用目录和配额。':'')+
      (best.window==='later'?'当前或近期有任务，等空闲后复查。':best.window==='verify'?'计划读数不完整，请先核实空闲时段。':'仅容量初筛通过。'):''
    return name(best.device)+' · '+diskName(best)+' 可安排 '+amount(best.room)+
      (q.gib?'，放入 '+q.gib+' GiB 后预算还剩 '+amount(best.room-Math.ceil(q.gib*1024)):'')+'。'+caution
  }
  function division(plan){
    const picks=['review','research','build','browser'].flatMap(k=>plan.top(k)?[kinds[k]+'可考虑 '+name(plan.top(k))]:[])
    return picks.length?picks.join('，')+'。':'目前没有通过初筛的专项工作机。'
  }
  async function measure(){
    if(!live||measurement?.busy)return
    measurement={busy:true};paint()
    try{
      const r=await fetch('/api/balance/caches',{method:'POST',headers:{'X-CueUp':'measure'},redirect:'error',signal:AbortSignal.timeout(6000)})
      if(!r.ok)throw Error()
      measurement=await r.json()
    }catch{measurement={error:true}}
    if(modal.open&&page==='balance')paint()
  }
  function balance(){
    if(!live){content.append(call('CueUp Balance','请在本机工作台打开。离线报告不含实时容量和授权。'));return}
    const plan=balanceData()
    content.append(item('CueUp Balance · 资源管家','已测 '+plan.current.length+' 台电脑 · 只预演，不派单或移动文件',btn('刷新读数',()=>env.refresh(''))))
    const operations=data().guide?.operations||[]
    const blocked=operations.filter(op=>['unknown','expired','review'].includes(op.state))
    const released=operations.filter(op=>op.releasedBy&&Date.now()-op.at<86400000)
    if(blocked.length||released.length){
      const entry=blocked[0]||released[0]
      content.append(item(blocked.length?blocked.length+' 项占用待核实':'近期已自动解除占用',
        name(entry.device)+' · '+releaseNote(entry),btn('协作日志',()=>open('log'))))
    }
    const type=select('文件用途',modes,preview.mode,v=>{preview.mode=v;paint()})
    const size=node('input')
    size.type='number';size.step='any';size.min='0';size.placeholder='预计占用 GiB'
    size.setAttribute('aria-label','预计占用 GiB');size.value=preview.gib??''
    size.disabled=preview.mode==='private'
    const result=node('div');result.setAttribute('aria-live','polite')
    const draw=()=>{
      const p=balanceData()
      result.replaceChildren(call(headlinePlan(p,preview),steps[preview.mode]))
    }
    updateProjection=draw
    size.oninput=()=>{preview.gib=size.validity.badInput?NaN:size.value===''?null:size.valueAsNumber;draw()}
    draw()
    content.append(controls(type,size),result,note('每卷预留 10%，至少 10 GiB。按单卷比较，不合计。可用容量不代表写入权限。'))
    if(plan.pressure.length)content.append(call('建议先控制新增占用',plan.pressure.map(x=>name(x.device)+' · '+diskName(x)).join('、')))
    if(plan.current.length)content.append(item('任务分工',division(plan)+'各项独立评估，执行前需复核并发和项目权限。'))
    const labels={runtime:'Codex 运行环境 · 保留离线能力',app:'Codex 应用缓存 · 先核对隐私',gradle:'Gradle 缓存 · 区分依赖与构建产物',xcode:'Xcode 构建目录 · 先分离签名和测试记录'}
    content.append(item('本机开发占用',measurement?.busy?'正在统计…':measurement?.error?'统计未完成，请稍后再试。':
      measurement?.caches?exact(new Date(measurement.at).toISOString())+' · 仅列出测到的同卷目录，占用不等于可释放量。':'按需统计 Codex、Gradle 和 Xcode 的目录大小，跳过外置链接。',btn('统计占用',measure)))
    if(measurement?.caches?.length===0)content.append(note('未测到符合条件的目录。缺失、跨卷、权限受限或超时均跳过。'))
    for(const entry of measurement?.caches||[])content.append(note(labels[entry.kind]+' · '+amount(entry.size)))
    for(const d of plan.rows){
      if(d.state!=='current'){content.append(item(name(d.device),signals[d.state]));continue}
      const info=node('section','balance-host')
      const roles=d.tasks.map(t=>kinds[t.kind]).join('、')
      const reason=d.role==='coordinator'?'保留交互、调度与验收':d.role==='observer'?'仅观察，未开放执行权':
        roles||reasons[d.agentReason]||'工作条件待核实'
      const queue=[d.running?'执行中 '+d.running+' 项':'',d.waiting?'待处理 '+d.waiting+' 项':'',d.dueSoon?'15 分钟内 '+d.dueSoon+' 项':''].filter(Boolean)
      info.append(item(name(d.device)+' · '+d.os,[reason,...queue].join(' · ')+' · CPU '+(d.cpu==null?'未知':d.cpu+'%')+' · 可用内存约 '+amount(d.available)+
        (d.ac===false?' · 电池供电':'')+' · '+exact(new Date(d.at).toISOString()),btn('依据',()=>open('devices',d.device))))
      if(!d.disks.length)info.append(note('未取得分卷读数'))
      for(const x of d.disks){
        const v=x.volume,row=node('div','balance-disk')
        const meter=node('meter')
        meter.min=0;meter.max=v.total;meter.value=v.total-v.free;meter.high=v.total-(x.reserve||0);meter.optimum=0
        meter.setAttribute('aria-label',volumes[v.kind]+'已用容量')
        row.append(node('span','',volumes[v.kind]+' · '+purposes[x.purpose]),meter,
          node('span','',amount(v.free)+' 可用 / '+amount(v.total)+(v.encrypted===false?' · 未加密':'')))
        info.append(row)
      }
      content.append(info)
    }
    content.append(note('读数保留 60 秒。未标示加密的卷请另行核实。签名、密钥和会话始终留在保护区。'))
  }
  const views={devices:hardware,suggest,balance,ci:projectCI,routine,log,prefs}
  function paint(){
    if(!modal.open)return
    const pos=content.scrollTop
    for(const b of menu.children)b.setAttribute('aria-pressed',String(b.dataset.page===page))
    content.replaceChildren();views[page]();content.scrollTop=pos
  }
  function open(tab='suggest',id=''){
    page=tab;selected=id
    if(!modal.open){modal.showModal();if(live)clock=setInterval(()=>{if(!document.hidden&&['suggest','devices','balance'].includes(page))sync()},10000)}
    paint();content.scrollTop=0
  }
  function compose(task,scope,options,boxes){
    const line=node('div','guide-inline')
    let explicit=false,tracked=false,skip=false
    const draw=()=>{
      line.replaceChildren()
      const k=M.classify(task.value),p=scope.value.trim(),sid=key(p,k),choices=list(p,k,task.value)
      const eligible=choices.candidates.map(x=>x.device).filter(id=>options.some(o=>o.d.id===id))
      const muted=state.muted[sid]
      const active=choices.pick?.device
      const pattern=state.learn&&p&&!muted&&!state.saved[sid]?M.tendency(state.items,sid,k,eligible,Date.now()):null
      const noteText=k==='ci'?'优先检查现有工作流和托管覆盖。':k==='models'?'仅局域网任务需专用模型入口，常规助手可能使用云端。':k==='write'?'请单独核实写入者与外发权限。':active?'建议 '+name(active)+' · '+kinds[k]:'没有合格候选 · '+kinds[k]
      line.append(node('span','',noteText),btn('查看依据',()=>{kind=k;project=p;open(k==='ci'?'ci':'suggest')}))
      const checked=options.filter((o,i)=>boxes[i].checked)
      if(active&&checked.length===0)line.append(btn('选用',()=>{
        const i=options.findIndex(o=>o.d.id===active&&o.b.id==='main')
        if(i>=0&&list(p,k,task.value).pick?.device===active){boxes[i].checked=true;boxes[i].dispatchEvent(new Event('input',{bubbles:true}));draw()}
      }))
      const picked=checked.length===1?checked[0].d.id:null
      if(pattern)line.append(note('最近 '+pattern.total+' 次中有 '+pattern.count+' 次选了 '+name(pattern.device)+'。是否记住这个项目的选择？'))
      if(state.learn&&eligible.length>1&&p)line.append(btn(skip?'本次已排除 · 撤销':'这次不学习',()=>{skip=!skip;draw()}))
      const target=pattern?.device||picked
      if(p&&target&&eligible.includes(target)&&!muted&&!state.saved[sid])line.append(btn('记住 '+name(target),()=>{state.saved[sid]=target;save();draw()}))
      if(pattern)line.append(btn('不再提醒',()=>{state.muted[sid]=true;save();draw()}))
      if(state.saved[sid])line.append(btn('撤销偏好',()=>{delete state.saved[sid];save();draw()}))
    }
    for(const field of [scope,task])field.addEventListener('input',draw)
    for(const box of boxes)box.addEventListener('change',()=>{explicit=true;draw()})
    draw()
    return {line,draw,record:targets=>{
      const k=M.classify(task.value),p=scope.value.trim()
      if(skip||tracked||!explicit||!p||!state.learn||targets.length!==1)return
      const eligible=list(p,k,task.value).candidates.map(x=>x.device).filter(id=>options.some(o=>o.d.id===id))
      state.items=M.record(state.items,key(p,k),k,eligible,targets[0].d.id,Date.now())
      tracked=true;save()
    }}
  }
  function sync(){
    if(live){
      let changed=false
      for(const id of Object.keys(state.idle)){
        const s=facts(id)
        if(!s||detail(id)?.equipmentFailed||!Array.isArray(state.idle[id]))continue
        const old=state.idle[id],next=M.idleSample(old,s,Date.now())
        if(old.length!==next.length||old.at(-1)?.at!==next.at(-1)?.at){state.idle[id]=next;changed=true}
      }
      if(changed)save()
    }
    if(modal.open&&page==='balance'&&content.contains(document.activeElement?.closest('input')||null)){
      updateProjection?.()
    }else if(modal.open&&page!=='ci'&&!modal.contains(document.activeElement?.closest('input')||null))paint()
  }
  const head=node('div','dialog-bar')
  head.append(glyph('tree'),node('h2','','工作建议'),button('关闭','close',()=>modal.close(),'action'))
  menu=node('div','guide-menu')
  for(const [k,v] of Object.entries(pages)){
    const b=btn(v,()=>open(k));b.dataset.page=k;menu.append(b)
  }
  content=node('div','dialog-body')
  modal.append(head,menu,content)
  $('showGuide').onclick=()=>{document.body.classList.remove('side-open');open()}
  modal.addEventListener('close',()=>{nearby=null})
  window.addEventListener('storage',e=>{if(live&&e.key===storage){state=read();sync()}})
  let clock
  modal.addEventListener('close',()=>clearInterval(clock))
  function recommend(text,project=''){
    const query=M.balanceQuestion(text)
    if(query){
      const plan=balanceData(query)
      const answer=live?[headlinePlan(plan,query),steps[query.mode],plan.current.length&&query.mode==='cache'?division(plan):'', '仅预演，未执行。'].filter(Boolean).join(' '):'离线报告不含实时读数，请在本机工作台打开 CueUp Balance。'
      return {text:answer,balance:query}
    }
    if(!/哪台|谁(能|可以|来|最适合|适合)|交给谁|推荐.*设备|分给谁/.test(text))return
    const k=M.classify(text)
    if(k==='models')return '仅局域网推理需要已核实的本地模型。请在工作建议里核对模型和任务，不会回退到云端。'
    if(k==='write')return '发布、签名或外发需要先核对唯一写入者和授权，不能按设备空闲程度决定。'
    if(k==='ci')return '请先在工作建议的「项目与 CI」核对工作流、仓库信任和托管覆盖。'
    if(k==='agent')return /编译|构建/.test(text)?'请说明要用的工具链和目标系统，例如「哪台适合 Rust 构建」。':undefined
    if(M.platforms(text).length>1)return '这项工作涉及多个系统。请分开核对每个平台的候选设备。'
    const {pick,list:all}=list(project,k,text)
    const basis={browser:'识别到浏览器，桌面空闲',windows:'Windows 浏览器可用，桌面空闲',mac:'已识别 Git、Cargo 和 rustc',linux:'已识别 Git 和 Node',build:'已识别 Git、Cargo 和 rustc',review:'已识别 Git，需另核对仓库访问权',research:'已识别 Python 3，资料访问权需另核对',diagnose:'主助手可用，需另核对日志权限',vm:'满足虚拟机资源要求'}
    const other=all.find(o=>o.decision!=='suggest'&&!['manager','service','observer'].includes(o.reason))
    const why=other?name(other.device)+' 暂不推荐，'+reasons[other.reason]+'。':''
    if(!pick)return kinds[k]+'暂时没有合格的工作机。'+(why||'请先刷新设备状态。')
    const e=facts(pick.device)
    const load=e&&fresh(e)&&Number.isFinite(e.cpu)&&Number.isFinite(e.available)?'，CPU '+e.cpu+'%，可用内存 '+amount(e.available):''
    return kinds[k]+'可以优先考虑 '+name(pick.device)+'。'+basis[k]+load+'。'+why+'仅建议，未派单。'
  }
  return {summary,open,sync,compose,recommend,showBalance:q=>{if(q)preview={...q};open('balance')}}
}
