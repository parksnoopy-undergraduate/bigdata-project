"""Small reference rule set, not a universal scientific comparability classifier."""

from collections.abc import Mapping

REQUIRED = (
    "task_id",
    "dataset_id",
    "split",
    "metric_id",
    "metric_version",
    "unit",
    "aggregation",
)
CONTROLLED = ("preprocessing_id", "runtime_protocol_id")


def classify(left: Mapping, right: Mapping) -> dict:
    missing = [
        key
        for key in REQUIRED + CONTROLLED
        if left.get(key) in (None, "", "unknown", "not_reported")
        or right.get(key) in (None, "", "unknown", "not_reported")
    ]
    if missing:
        return {"status": "insufficient_evidence", "fields": missing}
    incompatible = [
        key
        for key in ("task_id", "metric_id", "metric_version", "unit", "aggregation")
        if left[key] != right[key]
    ]
    if incompatible:
        return {"status": "not_comparable", "fields": incompatible}
    changed = [
        key for key in ("dataset_id", "split") + CONTROLLED if left[key] != right[key]
    ]
    return {
        "status": "controlled_retest_required" if changed else "directly_comparable",
        "fields": changed,
    }
