"""Domain-independent contracts. Values crossing the runtime boundary must be JSON."""

from __future__ import annotations

import json
import math
from abc import ABC, abstractmethod
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any


def require_json(value: Any) -> None:
    """Reject non-finite numbers, non-string keys and non-JSON objects."""
    if value is None or type(value) in (str, bool):
        return
    if type(value) is int:
        if abs(value) > 9_007_199_254_740_991:
            raise ValueError(
                "Integer exceeds safe cross-language JSON range; use a decimal string"
            )
        return
    if type(value) is float:
        if not math.isfinite(value):
            raise ValueError("Non-finite numbers are not JSON data")
        return
    if type(value) is list:
        for item in value:
            require_json(item)
        return
    if type(value) is dict:
        if any(type(key) is not str for key in value):
            raise TypeError("JSON object keys must be strings")
        for item in value.values():
            require_json(item)
        return
    raise TypeError(f"Unsupported JSON value: {type(value).__name__}")


def json_copy(value: Any) -> Any:
    require_json(value)
    return json.loads(json.dumps(value, allow_nan=False, ensure_ascii=False))


@dataclass(frozen=True)
class InputRecord:
    case_id: str
    payload: Any


@dataclass(frozen=True)
class OutputRecord:
    case_id: str
    value: Any


@dataclass(frozen=True)
class RunContext:
    run_id: str
    profile_id: str
    seed: int


class ComparisonModule(ABC):
    """Generated implementations return raw outputs, not authoritative metrics."""

    method_id: str
    profile_id: str

    @abstractmethod
    def run(
        self,
        inputs: Sequence[InputRecord],
        parameters: Mapping[str, Any],
        context: RunContext,
    ) -> Sequence[OutputRecord]:
        raise NotImplementedError


class TaskProfile(ABC):
    """Trusted domain extension. Never generated inside the candidate repair loop."""

    profile_id: str
    metric_id: str

    @abstractmethod
    def validate_input(self, payload: Any) -> None:
        raise NotImplementedError

    @abstractmethod
    def validate_output(self, value: Any) -> None:
        raise NotImplementedError

    @abstractmethod
    def evaluate(
        self, outputs: Sequence[OutputRecord], references: Mapping[str, Any]
    ) -> Mapping[str, float]:
        raise NotImplementedError
