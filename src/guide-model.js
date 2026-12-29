// Pure local calculations. No input here is executable or grants a capability.
;(function(root){
  'use strict'
  const day=86400000
  function classify(s){
    if(/仅(局域网|本地)|本地模型|lan.only/i.test(s))return 'models'
    if(/发布|签名|外发|发送邮件|合并\s*pr|\brelease\b|\bdeploy\b/i.test(s))return 'write'
    if(/pull.request|外部\s*pr|公开\s*pr|github.actions|\bci\b/i.test(s))return 'ci'
    if(/虚拟机|\bvm\b/i.test(s))return 'vm'
    if(/浏览器|网页验收|网页测试|playwright/i.test(s))return /windows|edge浏览器|win32/i.test(s)?'windows':'browser'
    if(/审查代码|代码审查|代码评审|看\s*diff|code.review/i.test(s))return 'review'
    if(/资料研究|查文献|资料整理|研究资料|整理资料|文献调研/.test(s))return 'research'
    if(/只读诊断|故障排查|排查故障|排查异常|查故障|查报错/.test(s))return 'diagnose'
    if(/rust|cargo/i.test(s))return /macos|mac 构建/i.test(s)?'mac':'build'
    if(/windows|缩放|真机|win32/i.test(s))return 'windows'
    if(/linux|wayland|ubuntu/i.test(s))return 'linux'
    if(/macos|xcode|mac 构建/i.test(s))return 'mac'
    return 'agent'
  }
  function platforms(s){
    return [['Windows',/windows|win32|edge浏览器/i],['macOS',/macos|xcode|\bmac\b/i],['Linux',/linux|ubuntu|wayland/i]]
      .filter(([,pattern])=>pattern.test(s)).map(([os])=>os)
  }
  function available(rows,kind,preferred,now){
    const list=(rows?.[kind]||[]).map(x=>x.decision==='suggest'&&(!Number.isFinite(x.at)||now-x.at>60000||x.at>now)
      ?{...x,decision:'verify',reason:'stale'}:x)
    const candidates=list.filter(x=>x.decision==='suggest')
    const pick=candidates.find(x=>x.device===preferred)||candidates[0]
    return {list,candidates,pick}
  }
  function record(items,project,kind,eligible,device,at){
    const options=[...new Set(eligible)].sort()
    if(options.length<2||!options.includes(device)||!project)return items
    return [...items.filter(i=>at-i.at>=0&&at-i.at<=30*day),{project,kind,options,device,at}].slice(-300)
  }
  function tendency(items,project,kind,eligible,at){
    const key=JSON.stringify([...new Set(eligible)].sort())
    const records=items.filter(x=>x.project===project&&x.kind===kind&&at-x.at>=0&&at-x.at<=30*day&&JSON.stringify(x.options)===key&&eligible.includes(x.device))
    if(records.length<5||eligible.length<2)return null
    const counts=eligible.map(device=>({device,count:records.filter(x=>x.device===device).length,total:records.length}))
    return counts.find(x=>x.count>=4&&x.count/x.total>=.8)||null
  }
  function baseline(items,sample,now){
    const matches=items.filter(x=>x.ac===sample?.ac&&x.idle===true&&x.at<=now&&now-x.at<=14*day&&Number.isFinite(x.cpu))
      .sort((a,b)=>a.at-b.at)
    if(matches.length<8)return {count:matches.length}
    const sorted=matches.slice(0,-3).map(x=>x.cpu).sort((a,b)=>a-b)
    const median=sorted[Math.floor(sorted.length/2)]
    const last=matches.slice(-3)
    return {count:matches.length,median,recheck:last.every(x=>x.cpu>=median+10)&&now-last[2].at<=60000}
  }
  function idleSample(items,s,now){
    const keep=items.filter(x=>x.at<=now&&now-x.at<=14*day).slice(-479)
    if(s?.idle!==true||typeof s.ac!=='boolean'||!Number.isFinite(s.cpu)||!(now>=s.at&&now-s.at<=60000)||
      keep.some(x=>Math.abs(x.at-s.at)<55000))return keep
    return [...keep,{cpu:s.cpu,at:s.at,idle:true,ac:s.ac}]
  }
  function overlaps(db,now){
    const times=[],names=new Map()
    for(const d of db.devices)for(const g of d.schedules||[]){
      if(g.stale||!(Math.abs(now-Date.parse(g.asOf))<=300000))continue
      for(const j of g.jobs||[]){
        if(j.mode!=='enabled')continue
        const name=j.title.trim().toLowerCase()
        const row={device:d.id,name:j.title,time:Date.parse(j.nextAt),source:g.source}
        if(name&&name!=='未命名')names.set(name,[...(names.get(name)||[]),row])
        if(row.time>=now&&row.time<now+day)times.push(row)
      }
    }
    const grouped=[]
    for(const x of times.sort((a,b)=>a.time-b.time)){
      const hit=grouped.find(g=>g[0].device===x.device&&x.time-g[0].time<=300000)
      if(hit)hit.push(x);else grouped.push([x])
    }
    return {same:[...names.values()].filter(g=>g.length>1),peaks:grouped.filter(g=>g.length>1)}
  }

  // Read only a narrow set of literal workflow fields. Unknown expressions stay unknown.
  const manifests=['package.json','Cargo.toml','Cargo.lock','pyproject.toml','package-lock.json','pnpm-lock.yaml','yarn.lock']
  const accepted=/^(?:package\.json|Cargo\.(?:toml|lock)|pyproject\.toml|(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock)|[\w.-]+\.ya?ml)$/i
  function inspect(files){
    if(!files.length||files.length>24)throw Error('请选择 1 至 24 个清单或工作流文件')
    const tools=new Set(),targets=new Set(),nodes=new Set(),locks=new Set()
    let matrixRust=false,external=false,unknown=false,privateRunner=false,sign=false,workflows=0,unix=false,tests=false
    for(const f of files){
      if(!accepted.test(f.name)||typeof f.text!=='string'||f.text.length>262144)throw Error('仅支持小于 256 KiB 的项目清单、依赖锁和工作流')
      if(/^(?:Cargo\.lock|package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/.test(f.name)){locks.add(f.name);continue}
      const s=f.text
      if(f.name==='package.json'){
        const p=JSON.parse(s);tools.add('Node.js')
        if(typeof p?.scripts?.test==='string')tests=true
        if(/cargo\b/.test(p?.scripts?.test||''))tools.add('Rust')
        continue
      }
      if(f.name==='Cargo.toml'){tools.add('Rust');unix||=/\b(?:unix|target_os\s*=\s*"macos")\b/.test(s);continue}
      if(f.name==='pyproject.toml'){tools.add('Python');continue}
      workflows++
      const clean=s.split(/\r?\n/).map(line=>line.split('#',1)[0]).join('\n')
      external||=/\bpull_request(?:_target)?\b/.test(clean)
      privateRunner||=/\bself-hosted\b/.test(clean)
      sign||=/\b(codesign|notarytool|signtool|publish|deploy|release)\b/i.test(clean.replace(/--release\b/g,''))
      const runner=[...clean.matchAll(/^\s*runs-on:\s*([^\n]+)/gm)].map(m=>m[1])
      if(!runner.length||runner.some(x=>/\$\{|[>{]/.test(x)||!/(ubuntu|linux|windows|macos)/i.test(x)))unknown=true
      for(const line of runner)for(const [k,v] of [['ubuntu','Linux'],['linux','Linux'],['macos','macOS'],['windows','Windows']])if(new RegExp('\\b'+k+'\\b','i').test(line))targets.add(v)
      for(const m of clean.matchAll(/^\s*node(?:-version)?:\s*\[([^\]]{1,120})\]/gm)){
        const versions=m[1].split(',').map(v=>v.trim().replace(/['"]/g,'')).filter(v=>/^\d+(\.\d+){0,2}$/.test(v))
        for(const v of versions)nodes.add(v)
        if(versions.length>1&&/\bcargo\s+(fmt|test|build|clippy)\b/.test(clean))matrixRust=true
      }
      if(/\bcargo\s+/.test(clean))tools.add('Rust')
      if(/\b(npm|yarn|pnpm|setup-node)\b/.test(clean))tools.add('Node.js')
      if(/\b(python3?|setup-python)\b/.test(clean))tools.add('Python')
      tests||=/\b(npm test|cargo test|pytest)\b/.test(clean)
    }
    return {tools:[...tools],targets:[...targets],nodes:[...nodes],locks:[...locks],matrixRust,external,privateRunner,unknown,sign,workflows,unix,tests}
  }
  function tips(c){
    const result=[]
    if(c.external||c.privateRunner)result.push(c.privateRunner&&c.external?'同时出现外来 PR 与自托管标签。核对触发范围，外来代码不得进入私人机器。':'外来代码留在隔离托管环境。可信版本另行核对后再补验。')
    if(c.matrixRust)result.push('Node 矩阵与 Rust 检查同时出现。先对照各任务耗时，评估把相同 Rust 检查独立执行一次，保留各版本 Node 测试。')
    if(c.sign)result.push('检测到发布或签名相关声明。构建、签名和发布分别确认。')
    if(!c.workflows||c.unknown)result.push('工作流覆盖不完整。补选工作流文件或核实其中的动态运行环境。')
    if(!c.tests)result.push('未识别到测试命令，请核对项目实际验收步骤。')
    if(c.tools.length&&!c.locks.length)result.push('尚未选中依赖锁，无法核对依赖版本。')
    if(c.unix)result.push('发现 Unix 平台条件，Windows 真机体验不能代替目标系统构建。')
    return result
  }
  function compareCost(m,compare){
    const s=m?.score
    if(m?.state!=='ready'||!Number.isSafeInteger(s?.localCost)||!Number.isSafeInteger(s?.cloudCost)||s.localCost<0||s.cloudCost<0)return 'unknown'
    if(!compare)return 'local'
    if(s.localCost===s.cloudCost)return 'equal'
    return s.localCost<s.cloudCost?'localLower':'checkCloud'
  }
  async function scanFolder(root){
    const read=async(fn)=>{
      try{return await fn()}catch(e){if(e.name!=='NotFoundError')throw e}
    }
    const files=[]
    for(const k of manifests){
      const handle=await read(()=>root.getFileHandle(k))
      if(handle)files.push(await handle.getFile())
    }
    const flow=await read(async()=>(await root.getDirectoryHandle('.github')).getDirectoryHandle('workflows'))
    if(flow)for await(const [name,entry] of flow.entries()){
      if(entry.kind!=='file'||!accepted.test(name)||!/.+\.ya?ml$/i.test(name))continue
      if(files.length===24)throw Error()
      files.push(await entry.getFile())
    }
    return files
  }
  function missingTools(profile,equipment){
    const requires={Rust:['rustc','cargo'],'Node.js':['node'],Python:['python3']}
    return ['git',...profile.tools.flatMap(k=>requires[k]||[])].filter(k=>!equipment.tools.includes(k))
  }
  function balanceQuestion(text){
    if(!/\bbalance\b|cueup\s*balance|资源(管家|分配|优化|调配)|资源.{0,5}(分配|调度)|(?:签名|私钥|密钥|会话).{0,6}(存哪|放哪)|怎么.{0,4}(分配资源|省空间)|硬盘|磁盘|存储|外置盘|数据盘|内置盘|空间(不够|不足|优化|分配|够吗|还剩)|省.{0,4}空间|少占.{0,4}空间|缓存.{0,12}(占|放|清|迁)|归档到|放(在)?哪.{0,6}盘|(?:\d|\s)(?:[gt]i?b|[gt])\s*.*(放哪|存哪|缓存|归档|批处理|暂存)|\bnas\b/i.test(text))return
    const size=text.match(/(\d+(?:\.\d+)?)\s*([gt])(?:i?b)?(?![a-z])/i)
    const mode=/密钥|签名|凭据|令牌|隐私|私人|私钥|敏感|会话|密码|\b(?:key|token)\b/i.test(text)?'private':
      /归档|备份|[nN][aA][sS]/.test(text)?'archive':/批处理|数据盘|处理中心|转码/.test(text)?'stage':'cache'
    return {mode,gib:size?Number(size[1])*(size[2].toLowerCase()==='t'?1024:1):null}
  }
  function placement(plan,mode,gib,now){
    const rows=(plan?.devices||[]).map(d=>d.state==='current'&&
      (!Number.isFinite(d.at)||d.at>now||now-d.at>60000)?{...d,state:'stale',tasks:[],disks:[]}:d)
    const current=rows.filter(d=>d.state==='current')
    const disks=current.flatMap(d=>d.disks.map(x=>({...x,device:d.device,window:d.batchWindow,role:d.role})))
    const valid=gib===null||(Number.isFinite(gib)&&gib>0&&gib<=1048576)
    const fit=x=>valid&&x.volume.readonly!==true&&x.room>0&&x.room>=Math.ceil((gib||0)*1024)
    const windowRank=x=>({preview:0,verify:1,later:2}[x.window]??3)
    const options=disks.filter(x=>{
      if(!fit(x))return false
      if(mode==='stage')return x.role==='worker'&&windowRank(x)<3&&['stage','workspace'].includes(x.purpose)
      return ['cache','archive'].includes(mode)&&x.role==='coordinator'&&x.purpose===mode
    }).sort((a,b)=>Number(a.purpose==='workspace')-Number(b.purpose==='workspace')||
      windowRank(a)-windowRank(b)||b.room-a.room)
    const top=kind=>current.find(d=>d.role==='worker'&&d.tasks.some(t=>t.kind===kind&&t.rank===1))?.device
    return {valid,rows,current,options,top,pressure:disks.filter(x=>x.purpose==='pressure')}
  }
  const api={balanceQuestion,placement,missingTools,scanFolder,manifests,compareCost,classify,platforms,available,record,tendency,baseline,idleSample,overlaps,inspect,tips,accepted}
  if(typeof module!=='undefined')module.exports=api
  else root.CueGuideModel=api
})(globalThis)
