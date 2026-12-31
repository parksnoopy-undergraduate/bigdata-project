"""TRUSTED FIXTURE RUNNER ONLY.

This in-process implementation is not suitable for generated or hostile Python.
Production must isolate candidates and evaluate their serialized outputs elsewhere.
"""

from __future__ import annotations

import time
import uuid
from collections.abc import Mapping, Sequence
from dataclasses import asdict

from .contracts import (
    ComparisonModule,
    InputRecord,
    OutputRecord,
    RunContext,
    TaskProfile,
    json_copy,
    require_json,
)


def validate_outputs(inputs, outputs, profile):
    if not isinstance(outputs, (list, tuple)):
        raise TypeError("Outputs must be a list or tuple, not an iterator or object")
    if any(not isinstance(x, OutputRecord) for x in outputs):
        raise TypeError("Every output must be an OutputRecord")
    expected_ids = [item.case_id for item in inputs]
    actual_ids = [item.case_id for item in outputs]
    if len(actual_ids) != len(set(actual_ids)):
        raise ValueError("Duplicate output case_id")
    if set(actual_ids) != set(expected_ids):
        raise ValueError("Output population mismatch: missing or unexpected case_id")
    for output in outputs:
        require_json(output.value)
        profile.validate_output(output.value)


def validate_population(profile, inputs, references):
    if not inputs:
        raise ValueError("Empty evaluation population")
    ids = [x.case_id for x in inputs]
    if any(type(x) is not str or not x for x in ids) or len(ids) != len(set(ids)):
        raise ValueError("Input case_id must be nonempty and unique")
    if set(references) != set(ids):
        raise ValueError("Reference population mismatch")
    for item in inputs:
        require_json(item.payload)
        profile.validate_input(item.payload)
    for reference in references.values():
        require_json(reference)
    for item in inputs:
        if hasattr(profile, "validate_reference"):
            profile.validate_reference(item.payload, references[item.case_id])
        else:
            profile.validate_output(references[item.case_id])


def evaluate_outputs(profile, inputs, references, outputs):
    validate_population(profile, inputs, references)
    validate_outputs(inputs, outputs, profile)
    if hasattr(profile, "validate_result"):
        by_id = {item.case_id: item.payload for item in inputs}
        for output in outputs:
            profile.validate_result(by_id[output.case_id], output.value)
    scores = dict(profile.evaluate(outputs, references))
    require_json(scores)
    if set(scores) != {profile.metric_id}:
        raise ValueError("Evaluator returned undeclared metrics")
    if any(type(value) not in (int, float) for value in scores.values()):
        raise TypeError("Metrics must be finite numbers")
    return scores


def run_trusted_fixture(
    module: ComparisonModule,
    profile: TaskProfile,
    inputs: Sequence[InputRecord],
    references: Mapping,
    *,
    seed: int = 1,
) -> dict:
    """Execute only reviewed, bundled implementations. No source/exec/import API."""
    if not isinstance(module, ComparisonModule):
        raise TypeError("Expected a ComparisonModule instance")
    if module.profile_id != profile.profile_id:
        raise ValueError("Module/profile mismatch")
    validate_population(profile, inputs, references)

    # Copy protects against accidental mutation, not hostile introspection.
    copied = tuple(InputRecord(x.case_id, json_copy(x.payload)) for x in inputs)
    context = RunContext(str(uuid.uuid4()), profile.profile_id, seed)
    start = time.perf_counter_ns()
    outputs = module.run(copied, {}, context)
    elapsed = time.perf_counter_ns() - start

    scores = evaluate_outputs(profile, inputs, references, outputs)
    return {
        "status": "succeeded",
        "scope": "trusted_engineering_fixture_not_paper_reproduction",
        "method_id": module.method_id,
        "profile_id": profile.profile_id,
        "run_id": context.run_id,
        "case_count": len(inputs),
        "metrics": scores,
        "module_runtime_ns": elapsed,
        "timing_scope": "module function call only; not a publication-grade benchmark",
        "outputs": [asdict(item) for item in outputs],
    }
