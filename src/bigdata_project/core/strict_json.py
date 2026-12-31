"""Strict JSON parsing at untrusted-data boundaries."""

import json


def loads(raw: str, max_bytes: int = 1_000_000):
    if not isinstance(raw, str):
        raise TypeError("Expected JSON text")
    if len(raw.encode("utf-8")) > max_bytes:
        raise ValueError("JSON exceeds size limit")

    def unique(pairs):
        obj = {}
        for key, value in pairs:
            if key in obj:
                raise ValueError("Duplicate JSON key: " + key)
            obj[key] = value
        return obj

    def nonfinite(value):
        raise ValueError("Non-finite JSON constant: " + value)

    result = json.loads(raw, object_pairs_hook=unique, parse_constant=nonfinite)
    from .contracts import require_json

    require_json(result)
    return result
