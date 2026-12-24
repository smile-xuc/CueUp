
for reason in ("timeout", "network", "rate_limit"):
    delays = [retry_delay_ms(reason, i, read_only=True, left_ms=30000) for i in (1, 2, 3)]
    assert delays == [BASE_MS, BASE_MS * 2, None]
    assert retry_delay_ms(reason, 1, left_ms=30000) is None
for reason in ("auth", "invalid_json", "unknown"):
    assert retry_delay_ms(reason, 1, read_only=True, left_ms=30000) is None
print("PASS")
