import {readFileSync} from 'node:fs'
export const hermesQuery=readFileSync(new URL('../../src/probes/hermes.sql',import.meta.url),'utf8')

export function parseActivity(lines, profile, at) {
  const groups = []
  const allowed = profile==='hermes' ? ['unknown','closed'] : ['unknown','running','done','aborted','failed']
  let end
  for (const s of lines) {
    if (s.startsWith('activity-end|')) {
      if (end !== undefined || !/^activity-end\|[01]$/.test(s)) return null
      end=s.endsWith('1')
    } else if (s.startsWith('activity|')) {
      const match=/^activity\|(telegram|cron|api|terminal|other)\|([1-9]\d{0,8})\|(\d{10})\|([a-z]+)$/.exec(s)
      if (!match || end!==undefined) return null
      const [,channel,count,stamp,signal]=match
      const age=Date.parse(at)-Number(stamp)*1000
      if (age < -300000 || age > 86700000 || !allowed.includes(signal) ||
          groups.some(g=>g.channel===channel)) return null
      groups.push({channel,count:Number(count),lastAt:new Date(Number(stamp)*1000).toISOString(),signal})
    }
  }
  if (end===undefined || (profile==='openclaw' && groups.reduce((n,g)=>n+g.count,0)>100)) return null
  return {groups,asOf:at,limited:end,stale:false}
}

// Replace complete snapshots. Keep only the last successful observation on failure.
export function reconcile(previous, next) {
  const devices=next.devices.map(d=>{
    const before=previous.devices.find(old=>old.id===d.id && old.runtime===d.runtime)
    const device={...d}
    if(d.activity===null && before?.activity)device.activity={...before.activity,stale:true}
    if(d.schedules)device.schedules=d.schedules.map(group=>{
      if(group.jobs!==null)return group
      const old=before?.schedules?.find(s=>s.source===group.source)
      return old?.jobs ? {...old,stale:true} : group
    })
    return device
  })
  const runs=next.runs.map(r=>{
    if (r.source!=='monitor' || r.metrics!==null) return r
    const before=previous.runs.find(old=>old.source==='monitor' && old.id===r.id &&
      old.device===r.device && old.project===r.project && old.title===r.title)
    return before?.metrics ? {...r,metrics:before.metrics,state:'stale'} : r
  })
  return {...next,devices,runs}
}
