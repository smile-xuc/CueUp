import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createDesk } from '../scripts/serve.mjs'
import { collect, inventory } from '../src/collect.mjs'

const devices = [
  {id:'local', name:'Local', profile:'local'},
  {id:'office', name:'Office', profile:'hermes', alias:'office-mac'},
  {id:'test', name:'Lab', profile:'openclaw', alias:'pc-test'},
  {id:'portable', name:'Linux', profile:'linux', alias:'portable'}
]
test('只允许已知配置与简单别名，拒绝任意命令、未知配置和重复 ID',()=>{
  for (const bad of [{alias:'-v'},{alias:'bad name'},{alias:'pc;echo'},{alias:'person@host'},{command:'echo'},{profile:'toString'},{id:'local'}]){
    assert.throws(()=>inventory([devices[0],{...devices[1],...bad}]))
  }
})
test('单个节点失败不影响其他设备，不转发 SSH 地址、原始输出或错误',async()=>{
  const data=await collect(devices, async row=>{
    if(row.profile==='linux')throw Error('private message')
    return {local:'crew:cli',hermes:'private text\ncrew:process\r\n22\r\n',openclaw:'crew:listener\r\n'}[row.profile]
  })
  assert.deepEqual(data.devices.map(d=>d.link),['local','reachable','reachable','unknown'])
  assert.deepEqual(data.devices.map(d=>d.check),['cli','process','listener','unknown'])
  assert.equal(data.devices[1].sessions24h,22)
  assert.doesNotMatch(JSON.stringify(data),/office-mac|alias|private|pc-test/)
  assert.deepEqual(data.runs,[])
})
test('只有本次合法计数能进入结果，连接成功不等于助手状态正常',async()=>{
  const result=await collect(devices,async()=>'crew:unknown\nnot a number')
  assert.ok(result.devices.every(d=>d.check==='unknown' && !Object.hasOwn(d,'sessions24h')))
  assert.equal(result.devices[1].link,'reachable')
})
async function start(t,fn){
  const app=await createDesk(fn)
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  t.after(()=>{app.closeAllConnections();app.close()})
  return 'http://127.0.0.1:'+app.address().port
}
function sample(n){
  return collect(devices,async()=>'crew:process\n'+n)
}
const post=origin=>({method:'POST',headers:{Origin:origin,'X-CrewUP':'refresh'}})
test('刷新只接受同源的固定请求，不能指定主机或传入操作',async t=>{
  let calls=0
  const base=await start(t,()=>sample(++calls))
  const response=await fetch(base)
  assert.equal(response.headers.get('cache-control'),'no-store')
  const page=await response.text()
  assert.match(page,/CrewUP/)
  assert.doesNotMatch(page,/office-mac|pc-test/)
  const endpoint=base+'/api/refresh'
  const status=base+'/api/status'
  assert.equal((await fetch(status)).status,403)
  assert.equal((await fetch(status,{headers:{'X-CrewUP':'status',Origin:'https://example.org'}})).status,403)
  const cached=await fetch(status,{headers:{'X-CrewUP':'status'}})
  assert.equal((await cached.json()).devices[1].sessions24h,1)
  assert.equal((await fetch(base+'/api/send',post(base))).status,404)
  assert.equal((await fetch(endpoint)).status,405)
  assert.equal((await fetch(endpoint,post('https://another.invalid'))).status,403)
  assert.equal((await fetch(endpoint,{...post(base),body:'{}'})).status,403)
  assert.equal((await fetch(endpoint,{method:'POST',headers:{Origin:base}})).status,403)
  assert.equal((await fetch(endpoint+'?alias=example',post(base))).status,404)
  assert.equal(calls,1)
  const next=await (await fetch(endpoint,post(base))).json()
  assert.equal(next.devices[1].sessions24h,2)
  assert.match(await (await fetch(base)).text(),/"sessions24h":2/)
})
test('并发刷新复用采集，服务异常时保留最近成功数据',async t=>{
  let calls=0,release
  const pending=new Promise(resolve=>{ release=resolve })
  const base=await start(t,async()=>{
    const n=++calls
    if(n===2)await pending
    if(n>2)throw Error('unavailable')
    return sample(n)
  })
  const refresh=()=>fetch(base+'/api/refresh',post(base))
  const both=Promise.all([refresh(),refresh()])
  setTimeout(release,100)
  assert.deepEqual((await both).map(r=>r.status),[200,200])
  assert.equal(calls,2)
  assert.equal((await refresh()).status,503)
  assert.match(await (await fetch(base)).text(),/"sessions24h":2/)
})
