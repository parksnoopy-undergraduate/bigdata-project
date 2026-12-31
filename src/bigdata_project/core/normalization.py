"""Conservative scale conversion; never infer an unknown scale from its magnitude."""

from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal, InvalidOperation


@dataclass(frozen=True)
class NormalizedValue:
    raw_value: str
    raw_unit: str
    normalized_value: str
    normalized_unit: str
    rule_id: str


def number(value: str) -> Decimal:
    if not isinstance(value, str):
        raise TypeError("Use a decimal string to preserve the reported representation")
    try:
        result = Decimal(value)
    except InvalidOperation as exc:
        raise ValueError("Invalid decimal value") from exc
    if not result.is_finite():
        raise ValueError("Non-finite decimal value")
    return result


def normalize(value: str, unit: str) -> NormalizedValue:
    raw = number(value)
    conversions = {
        "percent": ("fraction", Decimal("0.01"), "percent-to-fraction/v1"),
        "fraction": ("fraction", Decimal(1), "identity-fraction/v1"),
        "ms": ("s", Decimal("0.001"), "milliseconds-to-seconds/v1"),
        "s": ("s", Decimal(1), "identity-seconds/v1"),
    }
    if unit not in conversions:
        raise ValueError("Unknown unit; do not infer it from the value")
    normalized_unit, factor, rule = conversions[unit]
    if unit in {"percent", "fraction"}:
        maximum = Decimal(100) if unit == "percent" else Decimal(1)
        if not Decimal(0) <= raw <= maximum:
            raise ValueError(
                "Expected a bounded score, not an unbounded percent change"
            )
    elif raw < 0:
        raise ValueError("Duration cannot be negative")
    return NormalizedValue(value, unit, str(raw * factor), normalized_unit, rule)


def relative_change(baseline: str, proposed: str) -> str | None:
    """A signed numerical change, not a claim about which direction is better."""
    b, p = number(baseline), number(proposed)
    if b == 0:
        return None
    return str((p - b) / abs(b))
