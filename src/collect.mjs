import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { access, constants, readFile } from 'node:fs/promises'
import { dataDirectory } from './paths.mjs'
import { readSchedules, scheduleSources } from './schedules.mjs'
import { delimiter, isAbsolute, join } from 'node:path'
import Desk from './model.js'
import { hermesActivity, windowsActivity, parseActivity } from './activity.mjs'

const run = promisify(execFile)
export const sshOptions = Object.freeze([
  '-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','UpdateHostKeys=no',
  '-o','ForwardAgent=no','-o','ForwardX11=no','-o','ClearAllForwardings=yes',
  '-o','ControlMaster=no','-o','ControlPath=none','-o','ConnectTimeout=5','--'
])
export async function loadDevices() {
  try {
    return JSON.parse(await readFile(join(dataDirectory(),'devices.json'),'utf8'))
  } catch(e) {
    if(e.code==='ENOENT')return [{id:'local',name:'这台电脑',profile:'local'}]
    throw e
  }
}
const profiles = {
  local: { os: ({ darwin:'macOS', linux:'Linux', win32:'Windows' })[process.platform] || 'Local', runtime:'Codex' },
  hermes: { os:'macOS', runtime:'Hermes' },
  openclaw: { os:'Windows', runtime:'OpenClaw' },
  linux: { os:'Linux', runtime:'Codex CLI' }
}

// The remote command is selected only by profile. No user text is interpolated.
const checks = {
  hermes: [
    "if launchctl list | awk '$3 == \"ai.hermes.gateway\" && $1 ~ /^[0-9]+$/ {ok=1} END {exit !ok}'; then echo crew:process; else echo crew:unknown; fi",
    'if test -f "$HOME/.hermes/state.db"; then sqlite3 -readonly "$HOME/.hermes/state.db" "SELECT count(*) FROM sessions WHERE started_at BETWEEN unixepoch()-86400 AND unixepoch();" 2>/dev/null || true; fi'
  ].join('\n'),
  openclaw: 'powershell -NoProfile -NonInteractive -Command "if (Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 18789 -State Listen -ErrorAction SilentlyContinue) { Write-Output crew:listener } else { Write-Output crew:unknown }"',
  linux: 'if mise which codex >/dev/null 2>&1 || command -v codex >/dev/null 2>&1; then echo crew:cli; else echo crew:unknown; fi'
}

export function inventory(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 12) throw Error('设备数需为 1 到 12')
  const devices = rows.map(row => {
    if (!row || typeof row.profile !== 'string' || !Object.hasOwn(profiles, row.profile) ||
      !Object.keys(row).every(k=>['id','name','profile','alias','observe','dispatch','schedules','launchAgents'].includes(k))) throw Error('无效的设备配置')
    scheduleSources(row)
    if (row.dispatch !== undefined && (typeof row.dispatch !== 'boolean' ||
      !['hermes','openclaw'].includes(row.profile))) throw Error('仅 Hermes 与 OpenClaw 可选择单次派单')
    if (row.observe !== undefined && (typeof row.observe !== 'boolean' ||
      !['hermes','openclaw'].includes(row.profile))) throw Error('仅 Hermes 与 OpenClaw 可选择活动采集')
    const {id, name, profile, alias} = row
    if (profile === 'local' ? alias !== undefined :
      (typeof alias !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(alias))) throw Error('请使用现有的 SSH 别名')
    return {id, name, ...profiles[profile], link:'unknown', check:'unknown'}
  })
  Desk.validate({schema:1, capturedAt:new Date().toISOString(), devices, runs:[]})
  return devices
}

async function checkDevice({profile,alias,observe}) {
  if (profile === 'local') {
    for (const dir of (process.env.PATH || '').split(delimiter).filter(p=>isAbsolute(p))) {
      try {
        await access(join(dir,process.platform === 'win32' ? 'codex.exe' : 'codex'),constants.X_OK)
        return 'crew:cli'
      } catch { /* try the next location */ }
    }
    return 'crew:unknown'
  }
  let command = checks[profile]
  if (observe && profile==='hermes') command+='\n'+hermesActivity
  if (observe && profile==='openclaw') command=command.slice(0,-1)+'; '+windowsActivity+'"'
  const {stdout} = await run('/usr/bin/ssh',['-n',...sshOptions,alias,command],
    {encoding:'utf8', timeout:observe?22000:12000, maxBuffer:8192, killSignal:'SIGKILL'})
  return stdout
}

export async function collect(rows, probe = checkDevice, scheduleProbe) {
  const base = inventory(rows)
  const schedules=Promise.all(rows.map(row=>readSchedules(row,sshOptions,scheduleProbe)))
  const devices = await Promise.all(base.map(async (device, i) => {
    const row = rows[i]
    try {
      const text = await probe(row)
      const lines = text.trim().split(/\r?\n/)
      const expected = {local:'cli', linux:'cli', hermes:'process', openclaw:'listener'}[row.profile]
      const result = { ...device, link:row.profile==='local' ? 'local' : 'reachable' }
      if (lines.includes('crew:' + expected)) result.check=expected
      const marker = lines.findIndex(x=>x==='crew:'+expected || x==='crew:unknown')
      if (row.profile==='hermes' && marker >= 0 && /^\d{1,9}$/.test(lines[marker+1]||'')) {
        result.sessions24h=Number(lines[marker+1])
      }
      if (row.observe) result.activity=parseActivity(lines,row.profile,new Date().toISOString())
      return result
    } catch { return row.observe ? {...device,activity:null} : device }
  }))
  const groups=await schedules
  devices.forEach((device,i)=>{if(groups[i])device.schedules=groups[i]})
  return Desk.validate({schema:1,capturedAt:new Date().toISOString(),devices,runs:[]})
}
