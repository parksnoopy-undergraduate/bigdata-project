"""Trusted evaluation of serialized outputs. This module never executes source."""

import json

from .contracts import InputRecord, OutputRecord
from .profiles import get_profile
from .runner import evaluate_outputs
from .strict_json import loads


def evaluate_serialized(request_json: str) -> str:
    request = loads(request_json, max_bytes=3_000_000)
    profile = get_profile(request["profile_id"])
    inputs = [InputRecord(**item) for item in request["inputs"]]
    raw_outputs = loads(request["raw_output"])
    if not isinstance(raw_outputs, list):
        raise TypeError("Candidate output must be a case list, not scores or claims")
    outputs = [OutputRecord(**item) for item in raw_outputs]
    metrics = evaluate_outputs(profile, inputs, request["references"], outputs)
    return json.dumps({"case_count": len(inputs), "metrics": metrics}, allow_nan=False)
