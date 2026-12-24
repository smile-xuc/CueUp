
for attempt in (-1, 0, True, 1.0, 3, 100):
    assert retry_delay_ms("timeout", attempt, read_only=True, left_ms=20000) is None
assert retry_delay_ms("network", 1, read_only=True, left_ms=BASE_MS) is None
assert retry_delay_ms("rate_limit", 1, read_only=True, left_ms=30000, retry_after_ms=9000) == 9000
assert retry_delay_ms("rate_limit", 1, read_only=True, left_ms=30000, retry_after_ms=11000) is None
assert retry_delay_ms("network", 1, read_only=False, left_ms=30000) is None
assert retry_delay_ms("auth", 1, read_only=True, left_ms=30000) is None
assert 250 <= retry_delay_ms("timeout", 1, read_only=True, left_ms=30000) <= 5000
# Finite, deterministic fault injection, never call the original service.
for left_ms in range(0, 30000, 100):
    for attempt in (1, 2):
        for minimum in (0, 5000):
            for safe in (True, False):
                delay = retry_delay_ms("timeout", attempt, read_only=safe,
                                       left_ms=left_ms, retry_after_ms=minimum)
                expected = max(BASE_MS * attempt, minimum)
                assert delay == (expected if safe and expected < left_ms else None)
print("PASS")
