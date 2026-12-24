# Report one boolean. No job text, error, name or payload leaves the worker.
import json
from pathlib import Path

p = Path.home() / ".hermes" / "cron" / "jobs.json"
matched = False
if p.is_file() and not p.is_symlink() and p.stat().st_size <= 8388608:
    try:
        entries = json.loads(p.read_bytes())["jobs"]
        matched = any(
            j.get("name") == "hermes-auto-update" and j.get("last_status") == "error"
            and "connection" in str(j.get("last_error", "")).lower()
            for j in entries
        )
    except (ValueError, KeyError, TypeError, AttributeError):
        pass
print("CONNECTION" if matched else "UNKNOWN")
