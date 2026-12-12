import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { inventory, loadDevices, sshOptions } from '../src/collect.mjs'
import Desk from '../src/model.js'
import { record, validProject } from '../src/receipts.mjs'

const base='http://127.0.0.1:4178'
const usage='用法：node scripts/cueup.mjs brief | status | refresh | check <id> | plan <id> [--project <name>] | send <id> [--project <name>] --confirm < task.txt'

export async function snapshot(action) {
  if(action==='brief')return Desk.overview(await snapshot('status'))
  if (!['status','refresh'].includes(action)) throw Error(usage)
  const response=await fetch(base+'/api/'+action,{
    method:action==='status'?'GET':'POST',headers:{Origin:base,'X-CueUp':action},
    redirect:'error',signal:AbortSignal.timeout(28000)
  })
  if (!response.ok) throw Error('unavailable')
  return Desk.validate(await response.json())
}

function invoke(args, task, timeout=300000) {
  return new Promise((resolve,reject)=>{
    const child=execFile('/usr/bin/ssh',args,{timeout,maxBuffer:1048576,killSignal:'SIGKILL'},
      (error,stdout)=>error?reject(error):resolve(stdout))
    child.stdin.on('error',reject)
    child.stdin.end(task)
  })
}

export async function check(rows,id,execute=invoke){
  inventory(rows)
  const target=rows.find(row=>row.id===id)
  if(!target || !['hermes','openclaw'].includes(target.profile))throw Error('target')
  const hermes=target.profile==='hermes'
  const command=hermes?'~/.local/bin/hermes chat --help':'openclaw.cmd agent --help'
  const flags=hermes?['--query-file','--oneshot','--quiet']:['--session-key','--message-file','--json']
  const help=await execute([...sshOptions,target.alias,command],'',22000)
  const supported=flags.every(flag=>new RegExp('(?:^|\\s)'+flag+'(?:\\s|,|$)','m').test(help))
  return {id,profile:target.profile,enabled:target.dispatch===true,supported}
}

export async function dispatch(rows, args, input, execute, log) {
  inventory(rows)
  const [action,id,...options]=args
  const preview=action==='plan'
  if(!preview && (action!=='send' || options.pop()!=='--confirm'))throw Error(usage)
  if(options.length && !(options.length===2 && options[0]==='--project' && validProject(options[1])))throw Error(usage)
  const project=options[1]
  const target=rows.find(row=>row.id===id)
  if (!target || !['hermes','openclaw'].includes(target.profile)) throw Error('target')
  const plan={id,profile:target.profile,enabled:target.dispatch===true}
  if(project)plan.project=project
  if (preview) return plan
  if (!plan.enabled || input.isTTY) throw Error('disabled')
  const chunks=[]
  let length=0
  for await (const chunk of input){
    length+=Buffer.byteLength(chunk)
    if(length>8192)throw Error('length')
    chunks.push(Buffer.from(chunk))
  }
  const task=new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks)).trim()
  if(!task || task.includes('\0')) throw Error('input')
  // No shell arguments from the message. Each OpenClaw request has a separate session.
  const command=target.profile==='hermes' ?
    '~/.local/bin/hermes chat --query-file - --oneshot --quiet' :
    'openclaw.cmd agent --session-key agent:main:cueup-'+randomUUID()+' --message-file - --json'
  const receipt=randomUUID().replaceAll('-','')
  if(project)await log(receipt,id,'start',project)
  else await log(receipt,id,'start')
  try {
    const stdout=await execute([...sshOptions,target.alias,command],task)
    const reply=parseReply(target.profile,stdout)
    await log(receipt,id,'reply')
    return {id,profile:target.profile,receipt,reply}
  } catch (error){
    await log(receipt,id,'unknown')
    throw error
  }
}

function parseReply(profile,stdout) {
  let reply=stdout.trim()
  if(profile==='openclaw'){
    const response=JSON.parse(stdout)
    if(response.status && response.status!=='ok') throw Error('result')
    reply=(response.result?.payloads??response.payloads??[]).map(p=>p.text).filter(s=>typeof s==='string').join('\n').trim()
  }
  if(!reply)throw Error('empty')
  return reply
}

export async function main(){
  const args=process.argv.slice(2)
  try{
    const result=args.length===1 && ['brief','status','refresh'].includes(args[0]) ?
      await snapshot(args[0]) : args.length===2 && args[0]==='check' ?
      await check(await loadDevices(),args[1]) : await dispatch(await loadDevices(),args,process.stdin,invoke,record)
    console.log(JSON.stringify(result))
  } catch{
    console.error(usage)
    console.error('未获得结果。请检查服务、设备清单与授权。派单超时或中断时请先核对原机，避免重复执行。')
    process.exitCode=1
  }
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) await main()
