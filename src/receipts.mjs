import { constants } from 'node:fs'
import { mkdir, open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import Desk from './model.js'

const directory=join(homedir(),'.local','share','CrewUP')
const path=join(directory,'dispatch.jsonl')
const tailSize=65536

async function journal(flags) {
  const file=await open(path,flags | constants.O_NOFOLLOW | constants.O_NONBLOCK,0o600)
  try {
    const stat=await file.stat()
    if(!stat.isFile() || stat.nlink!==1 || stat.uid!==process.getuid() || (stat.mode & 0o077)) throw Error('permissions')
    return file
  } catch(error){await file.close();throw error}
}

// Optional short project labels never reach the remote command or task text.
export function validProject(value) {
  return typeof value==='string' && value.length<=24 && /^[\p{L}\p{N}][\p{L}\p{N} _.-]*$/u.test(value) &&
    value===value.trim() && !/^(sk-|gh[pousr]_|github_pat_)/i.test(value)
}

export async function record(id,device,phase,project) {
  if(project!==undefined && !validProject(project))throw Error('project')
  await mkdir(directory,{recursive:true,mode:0o700})
  const file=await journal(constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT)
  try {
    await file.write(JSON.stringify({id,device,phase,at:Date.now(),project})+'\n')
  } finally {await file.close()}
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
      project:prior?.row.project ?? project ?? null,device,source:'desk',state,evidence:evidence+elapsed}})
  }
  const recent=Array.from(runs.values()).sort((a,b)=>b.at-a.at).slice(0,50).map(item=>item.row)
  return Desk.validate({...snapshot,runs:[...snapshot.runs,...recent]})
}

export async function withReceipts(snapshot) {
  let file
  try {
    if(!process.getuid) return snapshot
    file=await journal(constants.O_RDONLY)
    const {size}=await file.stat()
    const buffer=Buffer.alloc(Math.min(tailSize,size))
    const {bytesRead}=await file.read(buffer,0,buffer.length,size-buffer.length)
    return receipts(snapshot,buffer.toString('utf8',0,bytesRead))
  } catch(error){
    if(error.code==='ENOENT')return snapshot
    throw error
  } finally {await file?.close()}
}
