"""Artifact bytes are the cross-language hash boundary; serialization is Python-only."""

import hashlib
import json

from .contracts import require_json


def sha256_bytes(data: bytes) -> str:
    if not isinstance(data, bytes):
        raise TypeError("Hash stored bytes, not a reconstructed JSON object")
    return "sha256:" + hashlib.sha256(data).hexdigest()


def serialize_plan(plan: dict) -> bytes:
    """Reference serialization, not RFC8785 and not a promised JS-equivalent encoder."""
    require_json(plan)
    return json.dumps(
        plan, sort_keys=True, separators=(",", ":"), allow_nan=False, ensure_ascii=False
    ).encode("utf-8")


def execution_identity(plan: dict, generation_metadata: dict | None = None) -> str:
    """Generation metadata is deliberately not part of execution identity."""
    return sha256_bytes(serialize_plan(plan))
