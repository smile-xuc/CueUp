// Only emit coarse, per-channel metrics. Native identifiers never cross SSH.
export const hermesQuery = `
WITH recent AS (
  SELECT session_id, max(timestamp) AS touched
  FROM messages WHERE timestamp BETWEEN unixepoch()-86400 AND unixepoch()
  GROUP BY session_id
), observations AS (
  SELECT CASE
    WHEN source='telegram' THEN 'telegram'
    WHEN source='cron' THEN 'cron'
    WHEN source IN ('cli','tui') THEN 'terminal'
    WHEN source='api_server' THEN 'api'
    ELSE 'other' END AS channel,
    max(started_at,coalesce(ended_at,0),coalesce(touched,0)) AS last_at,
    CASE WHEN ended_at IS NOT NULL THEN 'closed' ELSE 'unknown' END AS signal
  FROM sessions LEFT JOIN recent ON sessions.id=recent.session_id
), ranked AS (
  SELECT channel, last_at, signal,
    count(*) OVER (PARTITION BY channel) AS total,
    row_number() OVER (PARTITION BY channel ORDER BY last_at DESC,signal DESC) AS position
  FROM observations WHERE last_at BETWEEN unixepoch()-86400 AND unixepoch()
)
SELECT 'activity',channel,total,cast(last_at AS INTEGER),signal FROM ranked WHERE position=1;
SELECT 'activity-end',0;`

export const hermesActivity = `if test -f "$HOME/.hermes/state.db"; then
sqlite3 -batch -bail -noheader -separator '|' -readonly "$HOME/.hermes/state.db" "${hermesQuery}" 2>/dev/null || true
fi`

// PowerShell stays on the Windows worker. No shell interpolation of SSH or UI values.
export const windowsActivity = `
$ErrorActionPreference='Stop';
$WarningPreference='SilentlyContinue';
try {
  $raw=openclaw.cmd sessions --all-agents --active 1440 --limit 101 --json 2>$null;
  if($LASTEXITCODE -ne 0){throw 'failed'};
  $data=($raw | Out-String | ConvertFrom-Json);
  if($data.sessions -isnot [array]){throw 'invalid'};
  $rows=@($data.sessions);
  $now=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();
  $limited=[int]($rows.Count -gt 100 -or $data.count -gt $rows.Count);
  $out=@{};
  foreach ($item in ($rows | Select-Object -First 100)) {
    $time=[long]$item.updatedAt;
    if($time -le 0){throw 'no time'};
    if($time -gt $now -or $time -lt ($now-86400000)){continue};
    $channel='other';
    if($item.key -match '^agent:[^:]+:cron(:|$)'){$channel='cron'}
    elseif($item.key -match '^agent:[^:]+:telegram(:|$)' -or $item.lastChannel -eq 'telegram'){$channel='telegram'};
    if(!$out.ContainsKey($channel)){$out[$channel]=@{n=0;t=0;s='unknown'}};
    $g=$out[$channel];
    $g.n+=1;
    if($time -gt $g.t){
      $g.t=$time;
      $g.s=switch ([string]$item.status) {
        'done' {'done'} 'completed' {'done'} 'running' {'running'}
        'failed' {'failed'} 'aborted' {'aborted'} default {'unknown'}
      };
    };
  };
  foreach($channel in $out.Keys){
    $g=$out[$channel];
    Write-Output ('activity|'+$channel+'|'+$g.n+'|'+[math]::Floor($g.t/1000)+'|'+$g.s);
  };
  Write-Output ('activity-end|'+$limited);
} catch { Write-Output 'activity-unavailable' }`.replace(/\s+/g,' ').trim()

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
