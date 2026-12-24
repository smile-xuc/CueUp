

def retry_delay_ms(reason, attempt, *, read_only=False, left_ms=0, retry_after_ms=0):
    """Return a bounded delay or None. The caller must enforce its own deadline."""
    if read_only is not True or reason not in ("timeout", "network", "rate_limit"):
        return None
    if type(attempt) is not int or not 1 <= attempt < MAX_ATTEMPTS:
        return None
    if type(left_ms) is not int or type(retry_after_ms) is not int or retry_after_ms < 0:
        return None
    delay = max(BASE_MS * 2 ** (attempt - 1), retry_after_ms)
    return delay if delay <= 10000 and delay < left_ms else None
