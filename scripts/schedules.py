"""Read-only metadata probe. JSON output contains no commands, identifiers or job bodies."""
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import subprocess
import sys
import time

HOME = Path.home()
UTC = dt.timezone.utc


def title(value):
    if not isinstance(value, str) or not value.strip() or len(value.encode('utf-16-le')) > 192 or re.search(
        r"[<>@\\\x00-\x1f\u202a-\u202e\u2066-\u2069]|://|(?:sk-|gh[pousr]_|github_pat_|api[_ -]?key|bearer |password|token|/Users/|/home/)|[A-Za-z0-9_-]{32}|\d{8}|(?:\d+\.){3}\d+", value, re.I
    ):
        return "\u540d\u79f0\u5df2\u9690\u85cf"
    return value.strip()


def stamp(value):
    if not value:
        return None
    if isinstance(value, str):
        timestamp = dt.datetime.fromisoformat(value.replace('Z', '+00:00'))
        if timestamp.tzinfo is None:
            return None
    elif type(value) in (int, float):
        timestamp = dt.datetime.fromtimestamp(value / 1000, UTC)
    else:
        return None
    return timestamp.astimezone(UTC).strftime('%Y-%m-%dT%H:%M:%SZ')


def frequency(schedule):
    kind = schedule.get('kind')
    if kind in ('every', 'interval'):
        seconds = schedule.get('everyMs', 0) // 1000 or schedule.get('minutes', 0) * 60
        if isinstance(seconds, (int, float)) and 0 < seconds < 10**9:
            return 'every ' + str(int(seconds))
    if kind in ('once', 'at'):
        return 'once'
    expr = ' '.join(str(schedule.get('expr', '')).split())
    if re.fullmatch(r'[0-9*/?, -]{9,64}', expr) and len(expr.split()) in (5, 6):
        return 'cron ' + expr
    return 'custom'


def item(name, mode, rate, status=None, last=None, upcoming=None):
    result = {'ok':'ok','success':'ok','failed':'error','error':'error',
              'running':'running','skipped':'skipped'}.get(status, 'unknown')
    return dict(title=title(name), mode=mode, rate=rate, result=result, lastAt=stamp(last),
                nextAt=stamp(upcoming) if mode == 'enabled' else None)


def hermes():
    path = HOME / '.hermes/cron/jobs.json'
    data = json.loads(path.read_text(encoding='utf8'))
    rows = data if isinstance(data, list) else data['jobs']
    out = []
    for row in rows:
        mode = 'complete' if row.get('state') == 'completed' else (
            'enabled' if row.get('enabled') is True and row.get('state') != 'paused' else
            'paused' if row.get('enabled') is False or row.get('state') == 'paused' else 'unknown')
        status = 'running' if row.get('state') == 'running' else row.get('last_status')
        out.append(item(row.get('name'), mode, frequency(row.get('schedule', {})),
                        status, row.get('last_run_at'), row.get('next_run_at')))
    return out


def openclaw():
    # Avoid PowerShell's console encoding conversion and its verbose parse errors.
    raw = subprocess.run(['cmd.exe','/d','/c','openclaw.cmd cron list --all --json'],
                         stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                         check=True, timeout=17)
    data = json.loads(raw.stdout)
    rows = data['jobs']
    if data.get('hasMore') or len(rows) < data.get('total', 0):
        raise ValueError('incomplete')
    out = []
    for row in rows:
        state = row.get('state', {})
        status = 'running' if state.get('runningAtMs') else state.get('lastRunStatus', state.get('lastStatus'))
        mode = 'enabled' if row.get('enabled') is True else 'paused' if row.get('enabled') is False else 'unknown'
        out.append(item(row.get('name'), mode, frequency(row.get('schedule', {})),
                        status, state.get('lastRunAtMs'), state.get('nextRunAtMs')))
    return out


def calendar_rule(rule, now):
    # Estimate simple daily and weekly clock rules only. No guesses for complex recurrence.
    try:
        parts = dict(x.split('=', 1) for x in rule.removeprefix('RRULE:').split(';'))
        if set(parts) - {'FREQ','BYHOUR','BYMINUTE','BYSECOND','BYDAY','INTERVAL'}:
            return 'custom', None
        if parts.get('INTERVAL', '1') != '1' or parts.get('BYSECOND','0') != '0':
            return 'custom', None
        hour, minute = int(parts['BYHOUR']), int(parts.get('BYMINUTE', '0'))
        days = ['SU','MO','TU','WE','TH','FR','SA']
        if parts['FREQ'] == 'DAILY' and 'BYDAY' not in parts:
            weekdays = []
        elif parts['FREQ'] == 'WEEKLY':
            weekdays = [days.index(key) for key in parts['BYDAY'].split(',')]
        else:
            return 'custom', None
        when = dt.datetime.fromtimestamp(now).replace(hour=hour, minute=minute, second=0, microsecond=0)
        for offset in range(8):
            at = when + dt.timedelta(days=offset)
            if at.timestamp() > now and (not weekdays or (at.weekday()+1) % 7 in weekdays):
                marker = ','.join(map(str, weekdays)) or '*'
                return 'cron %s %s * * %s' % (minute, hour, marker), at.timestamp() * 1000
    except (KeyError, ValueError, TypeError):
        pass
    return 'custom', None


def codex():
    import tomllib
    folder = Path(os.environ.get('CODEX_HOME') or HOME/'.codex') / 'automations'
    out = []
    if not folder.is_dir():
        raise FileNotFoundError
    for path in sorted(folder.glob('*/automation.toml')):
        row = tomllib.loads(path.read_text(encoding='utf8'))
        rate, upcoming = calendar_rule(row.get('rrule',''), time.time())
        mode = {'ACTIVE':'enabled','PAUSED':'paused','FINISHED':'complete'}.get(row.get('status'),'unknown')
        out.append(item(row.get('name'), mode, rate, upcoming=upcoming))
    return out


def launchd():
    raw = subprocess.run(['/bin/launchctl','list'], stdout=subprocess.PIPE,
                         stderr=subprocess.DEVNULL, check=True, timeout=3)
    loaded = {}
    for line in raw.stdout.decode('utf8', 'replace').splitlines():
        columns = line.split(None, 2)
        if len(columns) == 3:
            loaded[columns[2]] = columns[:2]
    out = {}
    for path in (HOME/'Library/LaunchAgents').glob('*.plist'):
        try:
            entry = plistlib.loads(path.read_bytes())
            label = entry['Label']
            key = hashlib.sha256(label.encode('utf8')).hexdigest()
            if key not in ALLOWED:
                continue
            interval = entry.get('StartInterval')
            rate = 'every '+str(interval) if type(interval) is int and interval > 0 else 'custom'
            mode = 'enabled' if label in loaded else 'unknown'
            pid, code = loaded.get(label, ['-', '-'])
            status = 'running' if pid.isdigit() else 'error' if code not in ('0','-') else 'unknown'
            out[key] = item('launchd', mode, rate, status)
        except (KeyError, OSError, ValueError, TypeError, plistlib.InvalidFileException):
            continue
    return out


# The caller supplies only SHA-256 digests of explicitly selected LaunchAgent labels.
ALLOWED = []


def main():
    output = {}
    for source in sys.argv[1:]:
        try:
            output[source] = {'codex':codex,'hermes':hermes,'openclaw':openclaw,'launchd':launchd}[source]()
        except Exception:
            output[source] = None
    print(json.dumps(output, ensure_ascii=True, separators=(',',':')))


if __name__ == '__main__':
    main()
