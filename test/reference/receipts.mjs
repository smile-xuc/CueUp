import Desk from '../../src/model.js'

export function validProject(value) {
  return typeof value==='string' && value.length<=24 && /^[\p{L}\p{N}][\p{L}\p{N} _.-]*$/u.test(value) &&
    value===value.trim() && !/^(sk-|gh[pousr]_|github_pat_)/i.test(value)
}

export function receipts(snapshot, text, now=Date.now()) {
  const runs=new Map()
  for(const line of text.split('\n')){
    let item
    try { item=JSON.parse(line) } catch { continue }
    if(!item || !Object.keys(item).every(k=>['id','device','at','phase','project'].includes(k)))continue
    const {id,device,at,phase,project}=item
    if(project!==undefined && (phase!=='start' || !validProject(project)))continue
    const d=snapshot.devices.find(d=>d.id===device)
    if(!d || typeof id!=='string' || !/^[0-9a-f]{32}$/.test(id) || !Number.isSafeInteger(at) ||
      at<now-86400000 || at>now || !['start','reply','unknown'].includes(phase)) continue
    const prior=runs.get(id)
    if(phase==='start' ? prior : (!prior || prior.device!==device || prior.finished || prior.at>at))continue
    const state=phase==='reply'?'review':phase==='start' && now-at<300000?'waiting':'unknown'
    const time=new Date(at).toLocaleTimeString('zh-CN',{hour12:false})
    const evidence={review:'收到助手回复，结果请在派单端核对。',waiting:'等待回复，尚未确认执行状态。',unknown:'结果未明，请先在原机核对，避免重复派发。'}[state]
    const elapsed=prior?' · '+Math.round((at-prior.at)/1000)+' 秒':''
    runs.set(id,{at,device,finished:phase!=='start',row:{id:'cli-'+id,title:d.runtime+' · '+time+' · '+id.slice(0,6),
      project:Desk.brand(prior?.row.project ?? project ?? null),device,source:'desk',state,evidence:evidence+elapsed}})
  }
  const recent=Array.from(runs.values()).sort((a,b)=>b.at-a.at).slice(0,50).map(item=>item.row)
  return Desk.validate({...snapshot,runs:[...snapshot.runs,...recent]})
}
