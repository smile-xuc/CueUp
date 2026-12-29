"""Return timing evidence only. Never emit session IDs, messages, paths or process arguments."""
import json
import os
import platform
import subprocess
import time

def run(*args):
    return subprocess.check_output(args, stderr=subprocess.DEVNULL, timeout=2, text=True)

system = platform.system()
if system == "Darwin":
    import re
    boot = int(re.search(r"sec = (\d+)", run("/usr/sbin/sysctl", "-n", "kern.boottime"))[1])
    uptime = int((time.time() - boot) * 1000)
elif system == "Linux":
    with open("/proc/uptime") as f:
        uptime = int(float(f.read().split()[0]) * 1000)
elif system == "Windows":
    import ctypes
    ticks = ctypes.windll.kernel32.GetTickCount64
    ticks.restype = ctypes.c_uint64
    uptime = ticks()
else:
    raise ValueError()

result = dict(clock=int(time.time()*1000), uptime=uptime)
if SESSION and system == "Darwin":
    import sqlite3
    from pathlib import Path
    try:
        db = sqlite3.connect((Path.home()/".hermes/state.db").as_uri()+"?mode=ro", uri=True, timeout=1)
        db.execute("PRAGMA query_only=ON")
        count, ended = db.execute(
            "SELECT count(*),max(ended_at) FROM sessions WHERE source='tool' AND started_at BETWEEN ? AND ?",
            (START_MS/1000-3, START_MS/1000+15)).fetchone()
        db.close()
        lines = run("/bin/ps", "-U", str(os.getuid()), "-ww", "-o", "args=").splitlines()
        if lines:
            active = any("hermes chat" in s and "--oneshot" in s and "--query-file" in s for s in lines)
            result.update(sessions=count, ended=None if ended is None else int(ended*1000), active=active)
    except (OSError, sqlite3.Error, subprocess.SubprocessError, ValueError, TypeError):
        pass
print(json.dumps(result))
