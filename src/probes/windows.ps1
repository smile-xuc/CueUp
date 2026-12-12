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
} catch { Write-Output 'activity-unavailable' }
