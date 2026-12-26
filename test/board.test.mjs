import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import board from '../src/board.js'
import tasks from '../src/task-model.js'
const read=name=>JSON.parse(readFileSync(new URL('../examples/'+name+'.json',import.meta.url)))
const {threads}=read('board')

test('方向和身份按设备与角色区分，只统计 Agent 发起的求助，复核不重复计数',()=>{
  const edges=board.network([...threads,{...threads[0],from:'human'},{...threads[0],from:'win:main',to:'mini:main'}])
  assert.equal(edges.length,4)
  assert.deepEqual(edges.find(e=>e.id==='mini:main>win:main'),
    {id:'mini:main>win:main',from:'mini:main',to:'win:main',count:2,claimed:2,review:1,done:1})
  assert.equal(edges.find(e=>e.to==='linux:main').claimed,0)
  assert.equal(edges.find(e=>e.to==='mini:editor').count,1)
  assert.equal(board.network([]).length,0)
})
test('关系连线、Bot 和原任务筛选可追溯到同一条原始任务，且互不叠加',()=>{
  const pair='mini:main>win:main'
  assert.deepEqual(board.select(threads,{pair}),[threads[0],threads[3]])
  assert.deepEqual(board.select(threads,{task:threads[0].task}),[threads[0]])
  assert.deepEqual(board.select(threads,{agent:'win:main'}),[threads[0],threads[2],threads[3]])
  assert.deepEqual(board.select(threads,{agent:'mini:editor'}),[threads[1]])
  const grouped=board.sections(threads)
  assert.deepEqual(grouped.need.map(t=>t.id),[threads[0].id])
  assert.deepEqual(grouped.doing.map(t=>t.id),[threads[1].id,threads[2].id])
  assert.deepEqual(grouped.done.map(t=>t.id),[threads[3].id])
  assert.equal(threads.filter(board.attention).length,grouped.need.length)
  const taskIDs=read('demo').runs.map(tasks.runKey)
  for(const t of threads)if(t.task)assert.ok(taskIDs.includes(t.task))
})
test('补充说明不代表接手，退回后需要重新提交才可复核',()=>{
  const t=structuredClone(threads[0])
  t.events.push({actor:'human',kind:'return',text:'请再测一次',at:Date.now()},{actor:t.to,kind:'note',text:'已收到',at:Date.now()})
  assert.equal(board.phase(t),'return')
  assert.equal(board.stateName(t),'需补充')
  assert.equal(board.attention(t),true)
  assert.equal(board.network([t])[0].review,0)
  const draft=board.handoff(t)
  assert.ok(draft.includes('请再测一次')&&draft.includes('请勿执行'))
  assert.ok(!draft.includes(t.id)&&!draft.includes('--confirm'))
  t.events.push({...t.events[3]})
  assert.equal(board.network([t])[0].review,1)
})
test('留言仅接受短摘要，屏蔽明显的地址、凭据标记和控制字符',()=>{
  assert.ok(board.clean('用两条同名资料复现了问题。'))
  for(const bad of ['',' ','内容\n换行','<b>示例','192.0.2.3','密钥','a'.repeat(32),'中'.repeat(97),'https://example.invalid','API Key','/home/user']){
    assert.equal(board.clean(bad),false)
  }
})

test('自动检查暂停时提醒用户，区分候选与生产恢复，人工验收后清除提醒',()=>{
  const t=structuredClone(threads[0])
  t.automation={stage:'tested'}
  assert.equal(board.stateName(t),'候选待验收')
  t.automation.stage='recovered'
  assert.equal(board.stateName(t),'恢复待验收')
  assert.equal(board.attention(t),true)
  t.events.push({actor:'human',kind:'approve'})
  assert.equal(board.attention(t),false)
  const blocked={...threads[1],automation:{stage:'hold'}}
  assert.equal(board.stateName(blocked),'需确认')
  assert.ok(board.attention(blocked))
  assert.equal(board.sections([blocked]).need.length,1)
  assert.equal(board.attention({...blocked,automation:{stage:'working'}}),false)
  const returned={...structuredClone(threads[1]),events:[...threads[1].events,{actor:'human',kind:'return',text:'请补充样本',at:Date.now()}]}
  assert.equal(board.stateName(returned),'需补充')
  assert.equal(board.attention(returned),true)
})

test('团队发现单独展示，保留复核意见，归档前后均不占用人工待办',()=>{
  for(const stage of ['insight','inconclusive']){
    const t=structuredClone(threads[0])
    t.automation={stage}
    assert.deepEqual(board.sections([t]).insights,[t])
    assert.equal(board.attention(t),false)
    assert.equal(board.network([t])[0].review,0)
    t.events.push({actor:'human',kind:'approve',at:Date.now()})
    assert.deepEqual(board.sections([t]).done,[t])
    assert.equal(board.sections([t]).insights.length,0)
  }
})

test('定时故障只返回匹配同次运行的类别，隐藏原文并拒绝重名',async()=>{
  const {spawnSync}=await import('node:child_process')
  const probe=readFileSync(new URL('../src/board/diagnose.py',import.meta.url),'utf8')
  const checks=`
import hashlib, json
from unittest.mock import patch
from types import SimpleNamespace
SOURCE = ".openclaw"
WHEN = 1700000000
TITLE_HASH = hashlib.sha256(b"example").hexdigest()[:32]
class Fake:
    def __truediv__(self, part): return self
    def is_file(self): return True
    def is_symlink(self): return False
    def stat(self): return SimpleNamespace(st_size=1000)
    def read_bytes(self): return json.dumps({"jobs": entries}).encode()
job = {"name":"example","enabled":True,"state":{"lastStatus":"error","lastRunAtMs":WHEN*1000+25,"lastError":"test delivery failure with private details"}}
entries=[job]
with patch("pathlib.Path.home",return_value=Fake()):
    exec(PROBE)
    entries.append(job)
    assert diagnose()=="UNKNOWN"
    entries.pop()
    WHEN += 1
    assert diagnose()=="UNKNOWN"
    SOURCE = ".hermes"
    entries=[{"name":"example","enabled":True,"last_run_at":"2023-11-14T22:13:21Z","last_status":"error","last_error":"connection failure with private details"}]
    assert diagnose()=="CONNECTION"
`
  const result=spawnSync('python3',['-I','-B','-c','PROBE='+JSON.stringify(probe)+checks],{encoding:'utf8'})
  assert.equal(result.status,0,result.stderr)
  assert.equal(result.stdout.trim(),'DELIVERY')
})

test('每日短文显示两个协作方向，独立审稿人可追溯，来源仅接受论文编号',()=>{
  const t=structuredClone(threads[0])
  t.article={reviewer:'other:main'}
  assert.deepEqual(board.sections([t]).articles,[t])
  assert.equal(board.attention(t),false)
  assert.deepEqual(board.select([t],{agent:'other:main'}),[t])
  assert.deepEqual(board.select([t],{pair:t.to+'>other:main'}),[t])
  assert.equal(board.network([t]).length,2)
  assert.ok(board.network([t]).every(e=>e.review===0&&e.done===1))
  assert.equal(board.sourceURL('12345678'),'https://pubmed.ncbi.nlm.nih.gov/12345678/')
  for(const invalid of ['12345678?redirect','javascript:alert(1)','https://example.invalid','0182321',null])
    assert.equal(board.sourceURL(invalid),'')
  t.events.push({kind:'approve',actor:'human',at:Date.now()})
  assert.deepEqual(board.sections([t]).done,[t])
})

test('工作机只读论文探针拒绝任意网址、重定向和与主论文不符的响应',async()=>{
  const {spawnSync}=await import('node:child_process')
  const code=readFileSync(new URL('../src/board/autonomy/literature.py',import.meta.url),'utf8').split('\ntry:\n')[0]
  const checks=`
calls=[]
def fake(url,**params):
    calls.append((url,params))
    if "efetch" in url:
        return ('<PubmedArticleSet><PubmedArticle><MedlineCitation><PMID>12345678</PMID><Article><Abstract><AbstractText>'+('data '*55)+'</AbstractText></Abstract></Article></MedlineCitation></PubmedArticle></PubmedArticleSet>').encode()
    rows=[dict(pmid=k,title="Demo",abstractText="text "*80) for k in ['12345678','1234','22345678','22345678']]
    rows.append(dict(pmid='32345678',title="Demo",abstractText="text "*80,isRetracted="Y"))
    return json.dumps(dict(resultList=dict(result=rows))).encode()
get=fake
assert NoRedirect().redirect_request(None) is None
for bad in ["https://example.invalid","test?a=3","test\\nname","x' OR *"]:
    assert not search(bad,"")
assert not calls
assert not search("test topic","12345999")
assert [x['id'] for x in search("test topic","12345678")]==["12345678","22345678"]
assert 'NOT EXT_ID:12345678' in calls[-1][1]['query']
assert 'efetch' in calls[-2][0] and calls[-2][1]['id']=="12345678"
assert len(search("test topic",""))==2
`
  const res=spawnSync('python3',['-I','-B','-'],{input:code+checks,encoding:'utf8'})
  assert.equal(res.status,0,res.stderr)
})
