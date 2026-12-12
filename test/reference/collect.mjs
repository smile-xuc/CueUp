import {readSchedules, scheduleSources} from './schedules.mjs'
import Desk from '../../src/model.js'
import {parseActivity} from './activity.mjs'

const profiles = {
  local: { os: ({ darwin:'macOS', linux:'Linux', win32:'Windows' })[process.platform] || 'Local', runtime:'Codex' },
  hermes: { os:'macOS', runtime:'Hermes' },
  openclaw: { os:'Windows', runtime:'OpenClaw' },
  linux: { os:'Linux', runtime:'Codex CLI' }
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

export async function collect(rows, probe, scheduleProbe) {
  const base = inventory(rows)
  const schedules=Promise.all(rows.map(row=>readSchedules(row,[],scheduleProbe)))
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
