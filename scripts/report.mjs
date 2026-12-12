import {pathToFileURL} from 'node:url'
import {main} from './cueup.mjs'

export async function report(snapshot=null,{live=false}={}){
  if(live && snapshot===null)throw Error('需要本机快照')
  const input=snapshot===null?undefined:JSON.stringify(snapshot)
  const args=input===undefined?['report']:['report','--stdin']
  const result=main(args,{input,encoding:'utf8',maxBuffer:4194304})
  if(result.status!==0)throw Error('快照格式无效')
  return result.stdout
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url)main(['report',...process.argv.slice(2)])
