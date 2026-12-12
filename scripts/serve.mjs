import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'
import { collect, loadDevices } from '../src/collect.mjs'
import { reconcile } from '../src/activity.mjs'
import { withReceipts } from '../src/receipts.mjs'
import { report } from './report.mjs'
import Desk from '../src/model.js'

const host='127.0.0.1'

export async function createDesk(scan, decorate=async db=>db) {
  let current=await scan()
  let page=await report(current,{live:true})
  const status=async db=>JSON.stringify(Desk.validate(await decorate(db)))
  let pending
  async function refresh(){
    const next=reconcile(current,await scan())
    const html=await report(next,{live:true})
    current=next
    page=html
    return current
  }
  const server=createServer(async (req,res)=>{
    const respond=(code,body='',type='text/plain')=>{
      res.writeHead(code,{
        'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store',
        'Content-Security-Policy':"frame-ancestors 'none'; object-src 'none'",
        'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
        'Cross-Origin-Resource-Policy':'same-origin'
      })
      res.end(body)
    }
    const authority=host+':'+server.address().port
    if (req.headers.host !== authority) return respond(403)
    const action=req.headers['x-cueup'] ?? req.headers['x-crewup']
    if (req.method==='GET' && req.url==='/')return respond(200,page,'text/html')
    if (req.method==='GET' && req.url==='/healthz')return respond(200,'CueUp')
    if (req.method==='GET' && req.url==='/api/status'){
      if (action!=='status' || (req.headers.origin && req.headers.origin!=='http://'+authority)) return respond(403)
      try {
        return respond(200,await status(current),'application/json')
      } catch {return respond(503,'本机回执不可用')}
    }
    if (req.method==='GET' && req.url==='/favicon.ico')return respond(204)
    if (req.url!=='/api/refresh')return respond(404)
    if (req.method!=='POST')return respond(405)
    if(req.headers.origin!=='http://'+authority || action!=='refresh' ||
       req.headers['transfer-encoding'] || Number(req.headers['content-length']||0)!==0) return respond(403)
    try {
      pending ??= refresh().finally(()=>{pending=undefined})
      return respond(200,await status(await pending),'application/json')
    } catch {
      return respond(503,'检查失败')
    }
  })
  return server
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  try {
    const rows=await loadDevices()
    const server=await createDesk(()=>collect(rows),withReceipts)
    server.on('error',()=>{console.error('CueUp 无法监听本机端口 4178。');process.exitCode=1})
    server.listen(4178,host,()=>console.log('CueUp 已启动 http://127.0.0.1:4178/'))
  } catch {
    console.error('CueUp 启动失败，请检查私人设备清单与应用文件。')
    process.exitCode=1
  }
}
