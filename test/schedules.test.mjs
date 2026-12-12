import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {collect,inventory} from './reference/collect.mjs'
import {readSchedules} from './reference/schedules.mjs'
import {reconcile} from './reference/activity.mjs'
import {receipts} from './reference/receipts.mjs'
import {report} from '../scripts/report.mjs'
import Desk from '../src/model.js'

const row={id:'lab',name:'Lab',profile:'hermes',alias:'lab-mac'}
const task={title:'Weekly report',mode:'enabled',rate:'cron 0 9 * * 1',result:'error',lastAt:null,nextAt:null}
const query=async data=>collect([{...row,schedules:true}],async()=>'crew:process',async()=>data)
const sample=()=>JSON.parse(readFileSync(new URL('../examples/demo.json',import.meta.url)))
const probe=fileURLToPath(new URL('../scripts/schedules.py',import.meta.url))

test('计划探测单独开启，设备清单不能传入命令或任意来源',async()=>{
  let calls=0
  const db=await collect([row],async()=>'crew:process',()=>{calls++})
  assert.equal(calls,0)
  assert.equal(db.devices[0].schedules,undefined)
  for(const bad of [{schedules:'true'},{profile:'linux',schedules:true},{launchAgents:[]},
    {launchAgents:{'agent;foo':'Example'}},{launchAgents:{x:'https://example.org'}},
    {profile:'openclaw',launchAgents:{'org.example': 'Example'}}]){
    assert.throws(()=>inventory([{...row,...bad}]))
  }
  const label='org.example.sync'
  const digest=createHash('sha256').update(label).digest('hex')
  const groups=await readSchedules({...row,schedules:true,launchAgents:{[label]:'Index'}},[],async(_,sources)=>{
    assert.deepEqual(sources,['hermes','launchd'])
    return {hermes:null,launchd:{[digest]:task,other:{title:'unselected'}}}
  })
  assert.equal(groups[0].stale,true)
  assert.equal(groups[1].jobs[0].title,'Index')
  assert.doesNotMatch(JSON.stringify(groups),/org\.example|unselected|Weekly report/)
})

test('异常、完成和暂停分开统计，失联时只保留同一来源旧值，空列表清除旧记录',async()=>{
  const original=await query({hermes:[task,{...task,mode:'paused'},{...task,mode:'complete'}]})
  const fresh=Desk.scheduleSummary(original)
  assert.deepEqual(fresh,{sources:1,missing:0,total:3,enabled:1,errors:1,paused:1,complete:1,running:0})
  assert.equal(Desk.overview(original).schedules.total,3)
  assert.equal(Desk.scheduleSummary(original,Date.parse(original.capturedAt)+300001).total,0)
  const failed=await query(null)
  const stale=reconcile(original,failed)
  assert.equal(Desk.scheduleRows(stale).length,3)
  assert.equal(Desk.scheduleSummary(stale).missing,1)
  assert.equal(Desk.scheduleSummary(stale).errors,0)
  assert.equal(Desk.scheduleSummary(stale).total,0)
  assert.deepEqual(reconcile(stale,original),original)
  assert.equal(Desk.scheduleRows(reconcile(stale,await query({hermes:[]}))).length,0)
  failed.devices[0].schedules[0].source='launchd'
  assert.equal(Desk.scheduleRows(reconcile(original,failed)).length,0)
})

test('快照拒绝多余字段、重复来源和无效时间，探测失败隔离到单一来源',async()=>{
  for(const bad of [{prompt:'private'},{title:'https://example.org'},{rate:'custom command'},{mode:'invalid'},
    {lastAt:'now'},{mode:'paused',nextAt:'2026-02-01T00:00:00Z'}]){
    const db=await query({hermes:[{...task,...bad}]})
    assert.equal(db.devices[0].schedules[0].jobs,null)
    assert.equal(db.devices[0].check,'process')
    assert.doesNotMatch(JSON.stringify(db),/private|example\.org|custom command/)
  }
  const db=await query({hermes:[task]})
  db.devices[0].schedules.push(db.devices[0].schedules[0])
  assert.throws(()=>Desk.validate(db))
})

test('真实报告不加载合成数据，旧名称只在显示层和回执读出时替换',async()=>{
  const db=await query({hermes:[{...task,title:'CrewUP 日报'}]})
  const html=await report(db,{live:true})
  assert.doesNotMatch(html,/预览版兼容性|新版本验收|演示数据|id="demo"/)
  assert.match(html,/"example":false/)
  const line={device:row.id,id:'a'.repeat(32),phase:'start',at:1000,project:'CrewUp 原型'}
  const withLog=receipts(db,JSON.stringify(line),2000)
  assert.equal(withLog.runs[0].project,'CueUp 原型')
  assert.equal(line.project,'CrewUp 原型')
  const old=sample()
  old.runs[0].title='CrewUP 评审'
  old.runs[0].project='CrewUp'
  old.devices[0].name='CrewUP 终端'
  old.devices[0].schedules[0].jobs[0].title='CrewUp 计划'
  const view=Desk.display(old)
  assert.doesNotMatch(JSON.stringify(view),/crewup/i)
  assert.equal(view.runs[0].project,'CueUp')
  assert.equal(old.runs[0].project,'CrewUp')
})

test('Python 在来源机器过滤正文和标识，保留中文，避免错误输出，按本地时钟估算简单规则',()=>{
  const result=execFileSync('python3',['-I','-B','-c',String.raw`
import importlib.util, sys, json, datetime, hashlib, plistlib
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
spec=importlib.util.spec_from_file_location('check',sys.argv[1])
probe=importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)
probe.HOME=Path('/synthetic')
body={'name':'每周例会','prompt':'sensitive body','enabled':True,
      'schedule':{'kind':'cron','expr':'0 10 * * 1'},'state':{'lastRunAtMs':1780000000000,'lastRunStatus':'ok'}}
payload={'jobs':[body,dict(body,name='https://example.org',enabled=False)],'total':2}
def call(*args,**kwargs):
    return SimpleNamespace(stdout=json.dumps(payload,ensure_ascii=False).encode('utf8'))
with patch.object(probe.subprocess,'run',call):
    windows=probe.openclaw()
    payload['hasMore']=True
    try:probe.openclaw()
    except ValueError:pass
    else:raise AssertionError('partial page')
with patch.object(Path,'read_text',return_value=json.dumps([dict(body,state='completed',last_status='failed',next_run_at='2026-02-01T02:00:00+08:00')])):
    mac=probe.hermes()
with patch.object(Path,'glob',return_value=[Path('example.plist')]),patch.object(Path,'read_bytes',return_value=plistlib.dumps({'Label':'org.example','ProgramArguments':['sensitive body'],'StartInterval':90})),patch.object(probe.subprocess,'run',return_value=SimpleNamespace(stdout=b'-\t0\torg.example\n')):
    assert probe.launchd()=={}
    probe.ALLOWED=[hashlib.sha256(b'org.example').hexdigest()]
    agent=list(probe.launchd().values())
now=datetime.datetime(2026,1,5,11).timestamp()
rate,next_at=probe.calendar_rule('FREQ=WEEKLY;BYDAY=MO;BYHOUR=10;BYMINUTE=0',now)
assert datetime.datetime.fromtimestamp(next_at/1000)==datetime.datetime(2026,1,12,10)
assert probe.calendar_rule('FREQ=MONTHLY;BYHOUR=9',now)==('custom',None)
assert probe.calendar_rule('FREQ=DAILY;BYHOUR=9;BYMINUTE=5',now)[0]=='cron 5 9 * * *'
print(json.dumps([windows,mac,agent,rate]))
`,probe],{encoding:'utf8'})
  assert.doesNotMatch(result,/sensitive|prompt|example|ProgramArguments/)
  const [windows,mac,agent,rate]=JSON.parse(result)
  assert.equal(windows[0].title,'每周例会')
  assert.equal(windows[0].result,'ok')
  assert.equal(windows[1].title,'名称已隐藏')
  assert.equal(windows[1].mode,'paused')
  assert.equal(mac[0].mode,'complete')
  assert.equal(mac[0].nextAt,null)
  assert.equal(agent[0].rate,'every 90')
  assert.equal(rate,'cron 0 10 * * 1')
})
