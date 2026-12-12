import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import Desk from './model.js'

const source={local:'codex',hermes:'hermes',openclaw:'openclaw'}
const digest=label=>createHash('sha256').update(label).digest('hex')

export function scheduleSources(row){
  const origins=[]
  if(row.schedules!==undefined && (typeof row.schedules!=='boolean' || !Object.hasOwn(source,row.profile))) throw Error('定时任务配置无效')
  if(row.schedules)origins.push(source[row.profile])
  if(row.launchAgents!==undefined){
    const entries=row.launchAgents
    if(!['local','hermes'].includes(row.profile) || !entries || Array.isArray(entries) ||
       typeof entries!=='object' || !Object.keys(entries).length || Object.keys(entries).length>30 ||
       !Object.entries(entries).every(([key,name])=>/^[\w.-]{1,120}$/.test(key) && Desk.safeTitle(name))) throw Error('定时服务配置无效')
    origins.push('launchd')
  }
  return origins
}

async function query(row,origins,options){
  const hashes=Object.keys(row.launchAgents??{}).map(digest)
  const script=await readFile(new URL('../scripts/schedules.py',import.meta.url),'utf8')
  const code=script.replace('ALLOWED = []','ALLOWED = '+JSON.stringify(hashes))
  const local=row.profile==='local'
  const python=row.profile==='openclaw'?'python':'python3'
  // Only fixed interpreter flags and source enums enter the command.
  const args=['-I','-B','-',...origins]
  const output=await new Promise((resolve,reject)=>{
    const proc=execFile(local?python:'/usr/bin/ssh',local?args:[...options,row.alias,[python,...args].join(' ')],
      {encoding:'utf8',timeout:22000,maxBuffer:256*1024,killSignal:'SIGKILL'},
      (error,stdout)=>error?reject(error):resolve(stdout))
    proc.stdin.on('error',reject)
    proc.stdin.end(code)
  })
  return JSON.parse(output)
}

export async function readSchedules(row,options,probe=query){
  const origins=scheduleSources(row)
  if(!origins.length)return undefined
  let raw
  try{raw=await probe(row,origins,options)}catch{raw=null}
  const asOf=new Date().toISOString()
  return origins.map(source=>{
    try{
      let jobs=raw?.[source]
      if(source==='launchd'){
        if(!jobs || Array.isArray(jobs) || typeof jobs!=='object')throw Error('invalid')
        jobs=Object.entries(row.launchAgents).map(([key,title])=>{
          const loaded=jobs[digest(key)]
          return loaded ? {...loaded,title} :
            {title,mode:'unknown',rate:'custom',result:'unknown',lastAt:null,nextAt:null}
        })
      }
      if(!Array.isArray(jobs))throw Error('invalid')
      const group={source,asOf,jobs:jobs.map(job=>({...job,title:Desk.brand(job.title)})),stale:false}
      Desk.validateSchedules([group])
      return group
    }catch{
      return {source,asOf,jobs:null,stale:true}
    }
  })
}
