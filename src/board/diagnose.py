# The binary supplies SOURCE, WHEN and TITLE_HASH. No log or title is returned.
import datetime
import hashlib
import json
from pathlib import Path


def category(message):
    text = str(message).lower()
    rules = [
        ("RATE", ("rate_limit", "rate limit", "too many requests", "429")),
        ("TIMEOUT", ("timeout", "timed out", "deadline exceeded", "超时")),
        ("AUTH", ("unauthorized", "forbidden", "permission denied", "401", "403")),
        ("CONNECTION", ("connection", "network", "enotfound", "econnreset")),
        ("DELIVERY", ("deliver", "recipient", "announce", "投递")),
        ("FORMAT", ("invalid json", "parse error", "invalid response")),
    ]
    return next((code for code, terms in rules if any(w in text for w in terms)), "UNKNOWN")


def diagnose():
    path = Path.home() / SOURCE / "cron" / "jobs.json"
    if not path.is_file() or path.is_symlink() or path.stat().st_size > 8388608:
        return "UNKNOWN"
    data = json.loads(path.read_bytes())
    jobs = data if isinstance(data, list) else data["jobs"]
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
    return category(error)


try:
    print(diagnose())
except (ValueError, KeyError, TypeError, AttributeError, OSError, OverflowError):
    print("UNKNOWN")
