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
SELECT 'activity',channel,total,cast(last_at AS INTEGER),signal FROM ranked WHERE position=1
UNION ALL
SELECT 'moment',channel,n,t,signal FROM (
  SELECT channel,signal,count(*) AS n,cast(max(last_at) AS INTEGER) AS t
  FROM ranked GROUP BY channel,signal,cast(last_at/60 AS INTEGER)
  ORDER BY t DESC,channel,signal LIMIT 64
);
SELECT 'activity-end',0;
