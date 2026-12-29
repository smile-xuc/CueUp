// Persistent state is limited to task references, fingerprints and reminder times.
;(function(root){
  'use strict'
  const M=typeof module!=='undefined'?require('./task-model.js'):root.CueTaskModel
  const id=s=>typeof s==='string'&&/^(?:dup-)?[0-9a-f]{16}$/.test(s)
  const needs=t=>['review','attention'].includes(t.status)
  const stamp=t=>M.key([t.stamp,t.run?.metrics?.lanes?.map(l=>[l.code,l.failed,l.events?.find(e=>e.reason)?.startedAt])])
  function record(raw){
    if(!raw||!id(raw.stamp))return null
    return {stamp:raw.stamp,status:Object.hasOwn(M.groups,raw.status)?raw.status:'quiet',
      unread:raw.unread===true,remind:raw.remind===true,
      until:Number.isSafeInteger(raw.until)&&raw.until>0&&raw.until<8640000000000000?raw.until:0}
  }
  function sync(raw,t,now){
    const old=record(raw)
    const current=stamp(t)
    const item=old||{stamp:current,status:t.status,unread:needs(t),until:0,remind:false}
    // A temporary loss of telemetry must not manufacture an incident.
    if(t.status!=='stale'&&current!==item.stamp){
      const notify=M.notice(item,{...t,stamp:current})
      if(needs(t))item.until=0
      item.remind=false
      item.unread=notify
      item.status=t.status
      item.stamp=current
    }
    if(item.until&&now>=item.until){item.until=0;item.unread=true;item.remind=true}
    return item
  }
  function buckets(rows,records){
    const out={all:[],need:[],unread:[],later:[]}
    for(const t of rows){
      const r=records[t.id]
      if(!r)continue
      if(r.until){out.later.push(t);continue}
      if(needs(t))out.need.push(t)
      if(r.unread)out.unread.push(t)
      if(needs(t)||r.unread||r.remind)out.all.push(t)
    }
    out.all.sort((a,b)=>Number(needs(b))-Number(needs(a)))
    out.later.sort((a,b)=>records[a.id].until-records[b.id].until)
    return out
  }
  function layout(raw){
    return {axis:raw?.axis==='y'?'y':'x',ratio:Number.isFinite(raw?.ratio)?Math.min(70,Math.max(30,raw.ratio)):50}
  }
  function move(state,source,target,after){
    if(source===target||!state.tabs.includes(target))return
    const tabs=state.tabs.filter(k=>k!==source)
    tabs.splice(tabs.indexOf(target)+Number(after),0,source)
    state.tabs=tabs
  }
  // Count distinct device and Bot pairs from the exact batch only.
  function acceptance(t,items){
    const c=t.run?.context
    if(t.run?.source!=='desk'||c?.kind!=='run'||!c.expected)return null
    const group=items.filter(x=>x.run?.source==='desk'&&x.run.context?.batch===c.batch)
    const targets=new Set(),receipts=new Set(),versions=new Set(),rows=[]
    let inconsistent=false,failed=0,reported=0
    for(const x of group){
      const r=x.run,meta=r.context,key=r.device+':'+r.bot
      if(x.ambiguous||r.project!==t.run.project||r.device!==x.d.id||meta.kind!=='run'||meta.expected!==c.expected||targets.has(key)||receipts.has(r.id)){
        inconsistent=true;continue
      }
      targets.add(key);receipts.add(r.id)
      const report=r.state==='review'?meta.report:null
      if(report){versions.add(report.version);reported++;if(report.check==='fail')failed++}
      rows.push({name:x.d.name+' · '+r.bot,version:report?.version,state:report?.check||(r.state==='review'?'missing':'waiting')})
    }
    const flags=[]
    if(inconsistent||rows.length>c.expected)flags.push('批次记录冲突')
    if(versions.size>1)flags.push('版本不一致')
    if(failed)flags.push(failed+' 项未通过')
    if(reported<c.expected)flags.push('缺 '+(c.expected-reported)+' 份报告')
    if(c.comparison==='partial')flags.push('有回执待核实')
    return {rows,expected:c.expected,reported,label:flags.join(' · ')||'版本一致，各端自报通过，待验收'}
  }
  function related(t,items){
    const c=t.run?.context
    return items.filter(x=>x.id!==t.id&&(
      x.run?.context?.origin===t.id || c&&(c.origin===x.id||c.batch===x.run?.context?.batch||
      c.parent&&'cli-'+c.parent===x.run?.id||x.run?.context?.parent&&'cli-'+x.run.context.parent===t.run.id)))
  }
  function reference(t){
    return '「'+t.title+'」'+t.d.name+' · '+t.label+' · '+t.id+
      (t.run?.evidence?'\n'+t.run.evidence:t.job?.lastAt?'\n最近执行 '+t.job.lastAt:'')
  }
  const enc=new TextEncoder()
  const header=enc.encode('CueUp-1\n')
  async function derive(password,salt){
    if(typeof password!=='string'||password.trim().length<10||password.length>256)throw Error('phrase')
    const raw=await crypto.subtle.importKey('raw',enc.encode(password),'PBKDF2',false,['deriveKey'])
    return crypto.subtle.deriveKey({name:'PBKDF2',iterations:600000,hash:'SHA-256',salt},raw,
      {name:'AES-GCM',length:256},false,['encrypt','decrypt'])
  }
  async function seal(bundle,password){
    const salt=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12))
    const plain=enc.encode(JSON.stringify(bundle))
    if(plain.length>1048576)throw Error('limit')
    const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:header},await derive(password,salt),plain)
    const bytes=new Uint8Array(36+data.byteLength)
    bytes.set(header);bytes.set(salt,8);bytes.set(iv,24);bytes.set(new Uint8Array(data),36)
    return bytes
  }
  async function unseal(bytes,password){
    if(bytes.length>1048628||bytes.length<53||header.some((v,i)=>bytes[i]!==v))throw Error('file')
    const raw=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(24,36),additionalData:header},
      await derive(password,bytes.slice(8,24)),bytes.slice(36))
    const result=JSON.parse(new TextDecoder().decode(raw))
    if(result?.version!==1||!Array.isArray(result.state?.tabs)||!result.snapshot)throw Error('format')
    return result
  }
  function pack(state,items,notices,view,snapshot){
    return {version:1,state:M.restore(state,items),view:layout(view),snapshot,
      notices:Object.fromEntries(items.filter(t=>record(notices[t.id])).map(t=>[t.id,record(notices[t.id])]))}
  }
  const api={id,sync,buckets,record,layout,move,related,acceptance,reference,seal,unseal,pack}
  if(typeof module!=='undefined')module.exports=api
  else root.CueOrganizer=api
})(globalThis)
