// A workspace is a view of observed work. It never updates a source or dispatches it.
;(function(root){
  'use strict'
  const D=typeof module!=='undefined'?require('./model.js'):root.Desk
  const groups={attention:'需处理',review:'待验收',running:'执行中',waiting:'等回复',monitor:'监测中',planned:'计划中',stale:'待刷新',quiet:'已核对、结束或暂停'}
  const modes={status:'状态',project:'项目',device:'设备',group:'工作组'}
  // A compact local lookup key, not an authorization token. Never store titles,
  // task bodies or connection details in the tab list.
  function key(parts){
    let a=2166136261,b=5381
    const s=JSON.stringify(parts)
    for(let i=0;i<s.length;i++){
      const n=s.charCodeAt(i)
      a=Math.imul(a^n,16777619)
      b=Math.imul(b,33)^n
    }
    return [a,b].map(n=>(n>>>0).toString(16).padStart(8,'0')).join('')
  }
  const jobKey=j=>key(['job',j.device,j.source,j.title])
  const runKey=r=>key(['run',r.device,r.source,r.id])
  const jobResults={ok:'上次成功',skipped:'上次跳过',unknown:'结果未知',running:'执行中',error:'上次失败'}
  function scheduleState(j,expired){
    if(expired||j.stale)return ['stale','待刷新']
    if(j.result==='running')return ['running','执行中']
    if(j.mode==='paused')return ['quiet','已暂停']
    if(j.result==='error')return ['attention','上次失败']
    if(j.mode==='complete')return ['quiet','计划结束']
    if(j.mode==='unknown')return ['attention','待核实']
    return ['planned',j.nextAt?'已排期':'待定时间']
  }
  function runState(r,expired,checked){
    if(r.state==='accepted')return ['quiet','已验收']
    if(r.state==='review')return checked.has(r.id)?['quiet','已核对']:['review','待验收']
    if(expired||r.state==='stale')return ['stale','待刷新']
    if(r.source==='monitor'&&['current','recovered'].includes(r.state))return ['monitor',D.state[r.state]]
    if(r.state==='running')return ['running','执行中']
    if(r.state==='waiting')return ['waiting','等回复']
    return ['attention',D.state[r.state]]
  }
  function collect(db,now,checked=new Set(),deviceExpired=()=>false){
    const devices=new Map(db.devices.map(d=>[d.id,d]))
    const old=id=>now-Date.parse(db.capturedAt)>300000||deviceExpired(id)
    const rows=[],counts=new Map()
    const jobs=D.scheduleRows(db,now)
    for(const j of jobs){
      const id=jobKey(j)
      counts.set(id,(counts.get(id)||0)+1)
    }
    for(const r of D.projectRows(db,now)){
      const [status,label]=runState(r,old(r.device),checked)
      const fingerprint=[status,label,r.recordedAt,r.metrics?.failed24h,r.metrics?.fresh]
      rows.push({id:runKey(r),d:devices.get(r.device),title:r.title,origin:D.source[r.source],
        project:r.project,run:r,status,label,stamp:JSON.stringify(fingerprint)})
    }
    // Native schedule collectors have no stable job ID. Never attach an old
    // selection, group or draft to an arbitrary member of a duplicate set.
    const duplicates=new Set()
    for(const j of jobs){
      const id=jobKey(j),count=counts.get(id),ambiguous=count>1
      if(duplicates.has(id))continue
      if(ambiguous)duplicates.add(id)
      const [status,label]=ambiguous?['attention','同名 '+count+' 项']:scheduleState(j,old(j.device))
      rows.push({id:ambiguous?'dup-'+id:id,d:devices.get(j.device),title:j.title,origin:D.scheduleNames[j.source],
        project:null,job:j,ambiguous,status,label,stamp:JSON.stringify([status,label,j.lastAt,j.result])})
    }
    return rows
  }
  const validName=s=>D.botText(s)&&s.trim()===s
  function restore(raw,rows){
    const ids=new Set(rows.map(t=>t.id))
    const list=xs=>Array.isArray(xs)?[...new Set(xs.filter(id=>ids.has(id)))]:[]
    const tabs=list(raw?.tabs)
    const active=tabs.includes(raw?.active)?raw.active:tabs[0]||''
    return {tabs,active,anchor:tabs.includes(raw?.anchor)&&raw.anchor!==active?raw.anchor:'',
      recent:list(raw?.recent).filter(id=>tabs.includes(id)),pins:list(raw?.pins),
      mode:Object.hasOwn(modes,raw?.mode)?raw.mode:'status',
      names:Object.fromEntries(Object.entries(raw?.names||{}).filter(([id,s])=>ids.has(id)&&validName(s)))}
  }
  function activate(state,id){
    if(!id)return
    if(!state.tabs.includes(id))state.tabs.push(id)
    if(id===state.anchor)state.anchor=state.active
    state.active=id
    state.recent=[id,...state.recent.filter(k=>k!==id)]
  }
  function close(state,id){
    state.tabs=state.tabs.filter(x=>x!==id)
    state.recent=state.recent.filter(x=>x!==id)
    if(state.anchor===id)state.anchor=''
    if(state.active===id){
      state.active=state.recent.find(x=>x!==state.anchor)||state.tabs.find(x=>x!==state.anchor)||state.anchor
      if(state.active===state.anchor)state.anchor=''
    }
  }
  const previous=s=>s.recent.find(x=>x!==s.active&&x!==s.anchor)
  // Visited order and most-recently-used order have different semantics.
  // Keep a slot for closed tabs so browser history offsets stay valid.
  function navigation(){
    let path=[],index=-1,serial=0
    function visit(id){
      if(!id||path[index]?.id===id)return ''
      const replace=index<0||!path[index].id
      if(replace){
        index=Math.max(0,index)
        path[index]={id,token:++serial}
      }else{
        path.splice(index+1,Infinity,{id,token:++serial})
        if(path.length>100)path.shift()
        index=path.length-1
      }
      return replace?'replaceState':'pushState'
    }
    function target(s,step,start=index+step){
      if(!s||Math.abs(step)!==1)return null
      for(let i=start;i>=0&&i<path.length;i+=step){
        const {id}=path[i]
        if(id&&id!==s.active&&id!==s.anchor&&s.tabs.includes(id))return {id,index:i}
      }
      return null
    }
    function forget(id){for(const entry of path)if(entry.id===id)entry.id=''}
    return {visit,target,forget,token:()=>path[index]?.token,index:()=>index,
      find:token=>path.findIndex(entry=>entry.token===token),
      seek:i=>{if(path[i])index=i},
      clear:()=>{path=[];index=-1}}
  }
  function split(s,id){
    if(!id||id===s.active)return
    s.anchor=s.active
    activate(s,id)
  }
  function notice(prev,next){
    // No alert storm when a whole source times out and then returns.
    if(next.status==='stale')return false
    if(!prev||prev.status==='stale')return ['attention','review'].includes(next.status)
    if(prev.status==='running'&&next.status!=='running')return true
    if(prev.status==='attention'&&next.status!=='attention')return true
    return ['attention','review','waiting'].includes(next.status)&&prev.stamp!==next.stamp
  }
  function organize(rows,s,query='',changed=new Set()){
    const words=query.trim().toLowerCase().split(/\s+/)
    const sections=new Map(),pinned=[]
    const order=Object.keys(groups)
    const issue=t=>t.status==='attention'?(t.job?.result==='error'||t.run?.state==='errors'?0:t.run?.state==='delayed'?1:2):0
    const ranked=[...rows].sort((a,b)=>order.indexOf(a.status)-order.indexOf(b.status)||
      Number(s.pins.includes(b.id))-Number(s.pins.includes(a.id))||
      Number(changed.has(b.id))-Number(changed.has(a.id))||issue(a)-issue(b)||
      (a.status==='planned'?(Date.parse(a.job.nextAt)||Infinity)-(Date.parse(b.job.nextAt)||Infinity):0))
    for(const t of ranked){
      const text=[t.title,t.project,t.d.name,t.d.runtime,t.origin,t.label,t.bot,s.names[t.id]].join(' ').toLowerCase()
      if(!words.every(w=>text.includes(w)))continue
      if(s.mode==='status'&&s.pins.includes(t.id)){pinned.push(t);continue}
      const [value,title]=s.mode==='device'?[t.d.id,t.d.name]:
        s.mode==='project'?[t.project,t.project||'未关联项目']:
        s.mode==='group'?[s.names[t.id],s.names[t.id]||'未分组']:[t.status,groups[t.status]]
      if(!sections.has(value))sections.set(value,{id:s.mode+':'+JSON.stringify(value),title,rows:[]})
      sections.get(value).rows.push(t)
    }
    const result=Array.from(sections.values())
    if(s.mode!=='status')for(const g of result)g.rows.sort((a,b)=>Number(s.pins.includes(b.id))-Number(s.pins.includes(a.id)))
    if(s.mode!=='status')result.sort((a,b)=>Number(/:(null|undefined)$/.test(a.id))-Number(/:(null|undefined)$/.test(b.id)))
    if(pinned.length)result.unshift({id:'pins',title:'置顶',rows:pinned.sort((a,b)=>s.pins.indexOf(a.id)-s.pins.indexOf(b.id))})
    return result
  }
  const api={key,navigation,collect,jobKey,runKey,restore,activate,close,previous,split,organize,notice,validName,groups,modes,jobResults}
  if(typeof module!=='undefined')module.exports=api
  else root.CueTaskModel=api
})(globalThis)
