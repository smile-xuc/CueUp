# The binary supplies SOURCE, WHEN and TITLE_HASH. No log or title is returned.
import datetime
import hashlib
import json
import subprocess
import sys
from pathlib import Path


def category(message):
    text = str(message).lower()
    rules = [
        ("AUTH", ("unauthorized", "forbidden", "permission denied", "401", "403")),
        ("RATE", ("rate_limit", "rate limit", "too many requests", "429")),
        ("TIMEOUT", ("timeout", "timed out", "deadline exceeded", "超时")),
        ("CONNECTION", ("connection", "network", "enotfound", "econnreset")),
        ("DELIVERY", ("deliver", "recipient", "announce", "投递")),
        ("FORMAT", ("invalid json", "parse error", "invalid response")),
    ]
    return next((code for code, terms in rules if any(w in text for w in terms)), "UNKNOWN")


def schedules():
    # Match the inventory probe's authoritative store. New Windows installations
    # may have no jobs.json, or an outdated one after migration.
    if SOURCE == ".openclaw" and sys.platform == "win32":
        raw = subprocess.run(
            ["cmd.exe", "/d", "/c", "openclaw.cmd cron list --all --json"],
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            timeout=11, check=True,
        ).stdout
        if len(raw) > 8388608:
            return []
        data = json.loads(raw)
        jobs = data["jobs"]
        if data.get("hasMore") or len(jobs) < data.get("total", 0):
            return []
        return jobs
    path = Path.home() / SOURCE / "cron" / "jobs.json"
    if not path.is_file() or path.is_symlink() or path.stat().st_size > 8388608:
        return []
    data = json.loads(path.read_bytes())
    return data if isinstance(data, list) else data["jobs"]


def diagnose():
    jobs = schedules()
    matches = [j for j in jobs if isinstance(j.get("name"), str) and
               hashlib.sha256(j["name"].strip().encode()).hexdigest()[:32] == TITLE_HASH]
    if len(matches) != 1 or matches[0].get("enabled") is not True:
        return "UNKNOWN"
    job = matches[0]
    if SOURCE == ".hermes":
        dt = datetime.datetime.fromisoformat(job["last_run_at"].replace("Z", "+00:00"))
        if dt.tzinfo is None or job.get("state") in ("running", "paused", "completed"):
            return "UNKNOWN"
        at, status, error = dt.timestamp(), job.get("last_status"), job.get("last_error")
    else:
        state = job["state"]
        if state.get("runningAtMs"):
            return "UNKNOWN"
        at = state["lastRunAtMs"] / 1000
        status = state.get("lastRunStatus", state.get("lastStatus"))
        error = state.get("lastError")
    if status not in ("failed", "error") or int(at) != WHEN:
        return "UNKNOWN"
    if SOURCE == ".openclaw":
        if state.get("lastErrorReason") in ("auth", "auth_permanent", "billing"):
            return "AUTH_LOCKED" if job.get("canManage") is False else "AUTH"
    return category(error)


try:
    print(diagnose())
except (subprocess.SubprocessError, ValueError, KeyError, TypeError, AttributeError, OSError, OverflowError):
    print("UNKNOWN")
