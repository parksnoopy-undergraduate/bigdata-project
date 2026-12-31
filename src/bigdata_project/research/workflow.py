"""Evidence-bound research workflow. All persisted records are immutable JSON values."""

from __future__ import annotations

import base64
import hashlib
import importlib.util
import io
import json
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from dataclasses import asdict
from pathlib import Path

from bigdata_project.core.contracts import InputRecord, json_copy, require_json
from bigdata_project.core.evaluation import evaluate_serialized
from bigdata_project.core.normalization import normalize, number
from bigdata_project.core.profiles import get_profile
from bigdata_project.core.runner import validate_population
from bigdata_project.core.strict_json import loads

ARRAYS = (
    "sources",
    "observations",
    "reviews",
    "comparisons",
    "plans",
    "attempts",
    "searches",
    "imports",
)
MAX_JSON = 8_000_000
MAX_SOURCE = 2_000_000


def initial_state(title):
    _text(title, "title", 300)
    return {"schema_version": 1, "title": title, **{key: [] for key in ARRAYS}}


def _bytes(value):
    require_json(value)
    return json.dumps(
        value,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
        allow_nan=False,
    ).encode()


def _hash_bytes(value):
    return "sha256:" + hashlib.sha256(value).hexdigest()


def _hash(value):
    return _hash_bytes(_bytes(value))


def _record(value):
    return {"id": _hash(value), **value}


def _text(value, name, limit=10000):
    if type(value) is not str or not value.strip() or len(value) > limit:
        raise ValueError("invalid " + name)
    return value


def _keys(value, required, optional=()):
    if (
        type(value) is not dict
        or not set(required) <= set(value)
        or set(value) - set(required) - set(optional)
    ):
        raise ValueError("invalid fields")


def _state(state):
    _keys(state, ("schema_version", "title", *ARRAYS))
    if state["schema_version"] != 1 or type(state["schema_version"]) is not int:
        raise ValueError("invalid schema version")
    _text(state["title"], "title", 300)
    ids = set()
    for key in ARRAYS:
        if type(state[key]) is not list or len(state[key]) > 10000:
            raise ValueError("invalid records")
        for item in state[key]:
            if type(item) is not dict or type(item.get("id")) is not str:
                raise ValueError("invalid record")
            content = {k: v for k, v in item.items() if k != "id"}
            if item["id"] != _hash(content) or item["id"] in ids:
                raise ValueError("invalid or duplicate record identity")
            ids.add(item["id"])
    if len(_bytes(state)) > MAX_JSON:
        raise ValueError("state too large")


def _find(state, kind, identity):
    for item in state[kind]:
        if item["id"] == identity:
            return item
    raise ValueError("unknown " + kind + " identity")


def _append(state, kind, value):
    record = _record(value)
    if any(record["id"] == item["id"] for key in ARRAYS for item in state[key]):
        raise ValueError("duplicate record")
    state[kind].append(record)
    return record


def pdf_pages(raw: bytes) -> list[str]:
    from pypdf import PdfReader

    reader = PdfReader(io.BytesIO(raw), strict=True)
    if reader.is_encrypted or len(reader.pages) > 500:
        raise ValueError("encrypted or oversized PDF")
    pages = [page.extract_text() or "" for page in reader.pages]
    if sum(map(len, pages)) > 3_000_000 or not any(text.strip() for text in pages):
        raise ValueError("document has no usable text or is too large; OCR unavailable")
    return pages


def _source(payload):
    _keys(
        payload,
        (
            "name",
            "media_type",
            "content_base64",
            "access_level",
            "redistribution_allowed",
        ),
    )
    _text(payload["name"], "name", 300)
    if (
        payload["media_type"] not in ("text/plain", "application/pdf")
        or payload["access_level"] not in ("fulltext", "abstract", "metadata")
        or type(payload["redistribution_allowed"]) is not bool
    ):
        raise ValueError("invalid source settings")
    try:
        raw = base64.b64decode(payload["content_base64"], validate=True)
    except Exception as exc:
        raise ValueError("invalid source encoding") from exc
    if not raw or len(raw) > MAX_SOURCE:
        raise ValueError("invalid source size")
    if payload["media_type"] == "text/plain":
        text = raw.decode("utf-8-sig", errors="strict")
        if not text.strip() or len(text) > 3_000_000:
            raise ValueError("document has no usable text or is too large; OCR unavailable")
        pages, parser = [{"page": 1, "text": text}], "utf-8-sig/v1"
    else:
        from pypdf import __version__

        pages = [
            {"page": i, "text": text} for i, text in enumerate(pdf_pages(raw), 1)
        ]
        parser = "pypdf/" + __version__
    return {
        "name": payload["name"],
        "media_type": payload["media_type"],
        "access_level": payload["access_level"],
        "redistribution_allowed": payload["redistribution_allowed"],
        "original_base64": payload["content_base64"],
        "original_digest": _hash_bytes(raw),
        "parser": parser,
        "pages": pages,
    }


def _evidence(source, evidence):
    if type(evidence) is not list or not evidence or len(evidence) > 100:
        raise ValueError("evidence required")
    pages = {item["page"]: item["text"] for item in source["pages"]}
    for item in evidence:
        _keys(item, ("page", "quote"))
        if (
            type(item["page"]) is not int
            or item["page"] not in pages
            or _text(item["quote"], "quote", 10000) not in pages[item["page"]]
        ):
            raise ValueError("evidence quote not found on page")


def _proposal(source, observation):
    fields = (
        "method",
        "task",
        "dataset",
        "split",
        "metric",
        "metric_version",
        "direction",
        "cutoff",
        "aggregation",
        "unit",
        "value",
        "conditions",
        "evidence",
    )
    _keys(observation, fields)
    for key in fields[:10]:
        if observation[key] is not None:
            _text(observation[key], key, 1000)
    number(observation["value"])
    _evidence(source, observation["evidence"])
    if (
        type(observation["conditions"]) is not dict
        or len(observation["conditions"]) > 100
    ):
        raise ValueError("invalid conditions")
    for key, condition in observation["conditions"].items():
        _text(key, "condition", 200)
        _keys(condition, ("role", "state", "value"), ("evidence",))
        if condition["role"] not in (
            "control",
            "treatment",
            "explanatory",
        ) or condition["state"] not in (
            "known",
            "unknown",
            "not_reported",
            "not_applicable",
            "conflicting",
        ):
            raise ValueError("invalid condition")
        if condition["state"] == "known" and condition["value"] is None:
            raise ValueError("known condition requires value")
        if "evidence" in condition:
            _evidence(source, condition["evidence"])
    try:
        normalized = asdict(normalize(observation["value"], observation["unit"]))
    except ValueError as exc:
        if str(exc) != "Unknown unit; do not infer it from the value":
            raise
        normalized = None
    return {"source_id": source["id"], **observation, "normalized": normalized}


def _accepted(state, observation_id):
    decisions = [
        r for r in state["reviews"] if r.get("observation_id") == observation_id
    ]
    return bool(decisions and decisions[-1]["decision"] == "accepted")


def _comparison(state, left, right):
    reasons, incompatible, missing, retest_bad, retest_unknown = (
        [],
        False,
        False,
        False,
        False,
    )
    for field in (
        "task",
        "dataset",
        "split",
        "metric",
        "metric_version",
        "direction",
        "cutoff",
        "aggregation",
        "unit",
    ):
        a, b = left[field], right[field]
        if field == "unit" and left["normalized"] and right["normalized"]:
            a, b = (
                left["normalized"]["normalized_unit"],
                right["normalized"]["normalized_unit"],
            )
        if a in (None, "", "unknown", "not_reported") or b in (
            None,
            "",
            "unknown",
            "not_reported",
        ):
            missing = True
            reasons.append({"field": field, "reason": "missing"})
        elif a != b:
            incompatible = True
            reasons.append({"field": field, "reason": "different"})
            if field in ("task", "metric", "metric_version", "direction", "unit"):
                retest_bad = True
    for key in sorted(set(left["conditions"]) | set(right["conditions"])):
        a, b = left["conditions"].get(key), right["conditions"].get(key)
        if not a or not b or a["state"] != "known" or b["state"] != "known":
            missing = retest_unknown = True
            reasons.append(
                {"field": "conditions." + key, "reason": "missing_or_unresolved"}
            )
        elif a["role"] != b["role"] or (
            a["role"] != "treatment" and a["value"] != b["value"]
        ):
            incompatible = True
            reasons.append({"field": "conditions." + key, "reason": "different"})
    if not _accepted(state, left["id"]) or not _accepted(state, right["id"]):
        missing = retest_unknown = True
        reasons.append({"field": "review", "reason": "not_accepted"})
    if not left["conditions"] or not right["conditions"]:
        missing = retest_unknown = True
        reasons.append({"field": "conditions", "reason": "not_specified"})
    dependencies = [
        r["id"]
        for r in state["reviews"]
        if r.get("observation_id") in (left["id"], right["id"])
    ]
    return {
        "left_id": left["id"],
        "right_id": right["id"],
        "review_ids": dependencies,
        "reported_result": "not_comparable"
        if incompatible
        else "unknown"
        if missing
        else "comparable",
        "controlled_retest": "infeasible"
        if retest_bad
        else "unknown"
        if retest_unknown
        else "feasible",
        "reasons": reasons,
    }


def _evaluator_identity():
    from bigdata_project.core import (
        contracts,
        evaluation,
        profiles,
        runner,
        strict_json,
    )

    modules = [
        evaluation,
        runner,
        profiles,
        contracts,
        strict_json,
        sys.modules[__name__],
    ]
    result = {m.__name__: _hash_bytes(Path(m.__file__).read_bytes()) for m in modules}
    for name in (
        "bigdata_project.core.retrieval",
        "bigdata_project.core.execution",
        "bigdata_project.research.builtin",
    ):
        spec = importlib.util.find_spec(name)
        if spec and spec.origin:
            result[name] = _hash_bytes(Path(spec.origin).read_bytes())
    return result


def _methods(profile):
    from bigdata_project.core.profiles import (
        BuiltinSort,
        InsertionSort,
        WhitespaceTokens,
        WordTokens,
    )

    methods = {
        c.method_id: c
        for c in (BuiltinSort, InsertionSort, WhitespaceTokens, WordTokens)
    }
    return methods


def _builtin(implementation, profile):
    from bigdata_project.core import profiles

    if hasattr(profiles, "get_builtin"):
        return profiles.get_builtin(implementation, profile)
    cls = _methods(profile).get(implementation)
    if cls is None or cls.profile_id != profile:
        raise ValueError("unknown builtin implementation")
    return cls()


def _plan(state, payload):
    fields = (
        "question",
        "profile",
        "inputs",
        "references",
        "methods",
        "observation_ids",
        "seed",
        "timeout_seconds",
        "memory_mb",
    )
    _keys(payload, fields)
    _text(payload["question"], "question", 5000)
    profile = get_profile(payload["profile"])
    if (
        type(payload["inputs"]) is not list
        or len(payload["inputs"]) > 1000
        or type(payload["references"]) is not dict
    ):
        raise ValueError("invalid inputs")
    for item in payload["inputs"]:
        _keys(item, ("case_id", "payload"))
    validate_population(
        profile, [InputRecord(**i) for i in payload["inputs"]], payload["references"]
    )
    if type(payload["methods"]) is not list or not 2 <= len(payload["methods"]) <= 20:
        raise ValueError("at least two methods required")
    ids = set()
    for method in payload["methods"]:
        _keys(method, ("id", "kind", "implementation"))
        _text(method["id"], "method id", 200)
        _text(method["implementation"], "implementation", 100000)
        if (
            method["kind"] == "python"
            and len(method["implementation"].encode()) > 65536
        ):
            raise ValueError("candidate source too large")
        if method["id"] in ids or method["kind"] not in ("builtin", "python"):
            raise ValueError("invalid method")
        ids.add(method["id"])
        if method["kind"] == "builtin":
            _builtin(method["implementation"], payload["profile"])
    if type(payload["observation_ids"]) is not list or len(
        set(payload["observation_ids"])
    ) != len(payload["observation_ids"]):
        raise ValueError("invalid observation ids")
    for identity in payload["observation_ids"]:
        _find(state, "observations", identity)
        if not _accepted(state, identity):
            raise ValueError("observation requires acceptance")
    if (
        type(payload["seed"]) is not int
        or type(payload["timeout_seconds"]) is not int
        or not 1 <= payload["timeout_seconds"] <= 60
        or type(payload["memory_mb"]) is not int
        or not 64 <= payload["memory_mb"] <= 1024
    ):
        raise ValueError("invalid execution bounds")
    if len(payload["methods"]) * payload["timeout_seconds"] > 120:
        raise ValueError("combined method deadline exceeds execution budget")
    review_ids = [
        r["id"]
        for r in state["reviews"]
        if r.get("observation_id") in payload["observation_ids"]
    ]
    return {
        **payload,
        "review_ids": review_ids,
        "evaluator_identity": _evaluator_identity(),
        "scope": "registered task only; not a paper reproduction",
    }


def _current(state, plan):
    if plan["evaluator_identity"] != _evaluator_identity():
        raise ValueError("evaluator identity changed")
    for identity in plan["observation_ids"]:
        if not _accepted(state, identity):
            raise ValueError("observation review is no longer accepted")
    review_ids = [
        r["id"]
        for r in state["reviews"]
        if r.get("observation_id") in plan["observation_ids"]
    ]
    if review_ids != plan["review_ids"]:
        raise ValueError("plan review dependencies changed")


def _score(plan, outputs):
    request = {
        "profile_id": plan["profile"],
        "inputs": plan["inputs"],
        "references": plan["references"],
        "raw_output": _bytes(outputs).decode(),
    }
    aggregate = loads(evaluate_serialized(_bytes(request).decode()))
    contributions = {}
    for item in plan["inputs"]:
        case_id = item["case_id"]
        one = {
            **request,
            "inputs": [item],
            "references": {case_id: plan["references"][case_id]},
            "raw_output": _bytes(
                [x for x in outputs if x["case_id"] == case_id]
            ).decode(),
        }
        contributions[case_id] = loads(evaluate_serialized(_bytes(one).decode()))[
            "metrics"
        ]
    return {**aggregate, "per_case": contributions}


def _execute(plan, approval):
    results = []
    for method in plan["methods"]:
        start = time.perf_counter_ns()
        try:
            if method["kind"] == "python":
                from bigdata_project.core.execution import execute_candidate

                outputs = execute_candidate(
                    method["implementation"],
                    json_copy(plan["inputs"]),
                    timeout_seconds=plan["timeout_seconds"],
                    memory_mb=plan["memory_mb"],
                    seed=plan["seed"],
                )
            else:
                request = {
                    "profile": plan["profile"],
                    "implementation": method["implementation"],
                    "inputs": plan["inputs"],
                    "seed": plan["seed"],
                }
                child = subprocess.run(
                    [sys.executable, "-m", "bigdata_project.research.builtin"],
                    input=_bytes(request),
                    capture_output=True,
                    timeout=plan["timeout_seconds"],
                    check=False,
                )
                if child.returncode or len(child.stdout) > 1_000_000:
                    raise ValueError("builtin execution failed")
                outputs = loads(child.stdout.decode(), max_bytes=1_000_000)
            elapsed = time.perf_counter_ns() - start
            score = _score(plan, outputs)
            results.append(
                {
                    "method_id": method["id"],
                    "status": "succeeded",
                    "outputs": outputs,
                    "outputs_digest": _hash(outputs),
                    "scoring": score,
                    "runtime_ns": elapsed,
                }
            )
        except Exception as exc:
            elapsed = time.perf_counter_ns() - start
            results.append(
                {
                    "method_id": method["id"],
                    "status": "failed",
                    "error": type(exc).__name__,
                    "runtime_ns": elapsed,
                }
            )
    return {
        "kind": "execution",
        "plan_id": plan["id"],
        "approval_id": approval["id"],
        "evaluator_identity": plan["evaluator_identity"],
        "timing_scope": "isolated process wall time including startup; not a publication benchmark",
        "runtime": "python/" + sys.version.split()[0],
        "results": results,
    }


def _replay(plan, attempt):
    if (
        attempt["kind"] != "execution"
        or attempt["plan_id"] != plan["id"]
        or attempt["evaluator_identity"] != _evaluator_identity()
    ):
        raise ValueError("attempt identity mismatch")
    checks = []
    for result in attempt["results"]:
        if result["status"] != "succeeded":
            continue
        if _hash(result["outputs"]) != result["outputs_digest"]:
            raise ValueError("output identity mismatch")
        request = {"plan": plan, "outputs": result["outputs"]}
        proc = subprocess.run(
            [sys.executable, "-m", "bigdata_project.research.replay"],
            input=_bytes(request),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=30,
            check=False,
        )
        if proc.returncode or len(proc.stdout) > 2_000_000:
            raise ValueError("independent evaluator failed")
        scoring = loads(proc.stdout.decode(), max_bytes=2_000_000)
        if scoring != result["scoring"]:
            raise ValueError("replayed contributions differ")
        checks.append(
            {
                "method_id": result["method_id"],
                "outputs_digest": result["outputs_digest"],
                "scoring": scoring,
            }
        )
    return {
        "kind": "replay",
        "attempt_id": attempt["id"],
        "plan_id": plan["id"],
        "evaluator_identity": _evaluator_identity(),
        "results": checks,
    }


def _export(state):
    records = {key: json_copy(state[key]) for key in ARRAYS if key != "imports"}
    for source in records["sources"]:
        if not source["redistribution_allowed"]:
            # Omit the complete record, rather than creating a false identity.
            records["sources"] = [
                s for s in records["sources"] if s["redistribution_allowed"]
            ]
            break
    return {
        "nbformat": 4,
        "nbformat_minor": 5,
        "metadata": {
            "research_workflow": {
                "schema_version": 1,
                "title": state["title"],
                "records": records,
            }
        },
        "cells": [
            {
                "cell_type": "markdown",
                "id": "scope",
                "metadata": {},
                "source": [
                    "# Research workflow archive\n",
                    "Imported records are untrusted and cannot authorize execution.\n",
                ],
            }
        ],
    }


def _import(notebook):
    if (
        type(notebook) is not dict
        or notebook.get("nbformat") != 4
        or type(notebook.get("cells")) is not list
    ):
        raise ValueError("invalid notebook")
    manifest = notebook.get("metadata", {}).get("research_workflow")
    _keys(manifest, ("schema_version", "title", "records"))
    if manifest["schema_version"] != 1 or type(manifest["records"]) is not dict:
        raise ValueError("invalid manifest")
    allowed = set(ARRAYS) - {"imports"}
    if set(manifest["records"]) != allowed:
        raise ValueError("invalid manifest records")
    check = {
        "schema_version": 1,
        "title": manifest["title"],
        **manifest["records"],
        "imports": [],
    }
    _state(check)
    records = manifest["records"]
    for source in records["sources"]:
        _keys(
            source,
            (
                "id",
                "name",
                "media_type",
                "access_level",
                "redistribution_allowed",
                "original_base64",
                "original_digest",
                "parser",
                "pages",
            ),
        )
        rebuilt = _source(
            {
                "name": source["name"],
                "media_type": source["media_type"],
                "access_level": source["access_level"],
                "redistribution_allowed": source["redistribution_allowed"],
                "content_base64": source["original_base64"],
            }
        )
        if _record(rebuilt) != source or not source["redistribution_allowed"]:
            raise ValueError("source identity or parser mismatch")
    sources = {s["id"]: s for s in records["sources"]}
    observation_fields = (
        "method",
        "task",
        "dataset",
        "split",
        "metric",
        "metric_version",
        "direction",
        "cutoff",
        "aggregation",
        "unit",
        "value",
        "conditions",
        "evidence",
    )
    for observation in records["observations"]:
        _keys(observation, ("id", "source_id", "normalized", *observation_fields))
        if observation["source_id"] in sources:
            rebuilt = _proposal(
                sources[observation["source_id"]],
                {key: observation[key] for key in observation_fields},
            )
            if _record(rebuilt) != observation:
                raise ValueError("observation identity mismatch")
    for review in records["reviews"]:
        if review.get("kind") == "approval":
            _keys(
                review,
                ("id", "kind", "plan_id", "plan_digest", "actor", "time", "scope"),
            )
        else:
            _keys(review, ("id", "observation_id", "decision", "note", "actor", "time"))
            if review["decision"] not in ("accepted", "rejected"):
                raise ValueError("invalid imported review")
    for plan in records["plans"]:
        _keys(
            plan,
            (
                "id",
                "question",
                "profile",
                "inputs",
                "references",
                "methods",
                "observation_ids",
                "seed",
                "timeout_seconds",
                "memory_mb",
                "review_ids",
                "evaluator_identity",
                "scope",
            ),
        )
    for attempt in records["attempts"]:
        if attempt.get("kind") == "execution":
            _keys(
                attempt,
                (
                    "id",
                    "kind",
                    "plan_id",
                    "approval_id",
                    "evaluator_identity",
                    "timing_scope",
                    "runtime",
                    "results",
                ),
            )
        elif attempt.get("kind") == "replay":
            _keys(
                attempt,
                (
                    "id",
                    "kind",
                    "attempt_id",
                    "plan_id",
                    "evaluator_identity",
                    "results",
                ),
            )
        else:
            raise ValueError("invalid imported attempt")
    for comparison in records["comparisons"]:
        _keys(
            comparison,
            (
                "id",
                "left_id",
                "right_id",
                "review_ids",
                "reported_result",
                "controlled_retest",
                "reasons",
            ),
        )
    for search in records["searches"]:
        _keys(search, ("id", "query", "provider", "results"))
    # Notebook code, outputs and metadata outside the signed manifest are discarded.
    # All records remain quarantined; no imported approval is active.
    return {"manifest": manifest, "authorization": "none", "status": "quarantined"}


def _search(payload):
    _keys(payload, ("query",), ("limit",))
    query = _text(payload["query"], "query", 300)
    limit = payload.get("limit", 5)
    if type(limit) is not int or not 1 <= limit <= 20:
        raise ValueError("invalid search limit")
    url = "https://api.crossref.org/works?" + urllib.parse.urlencode(
        {
            "query.bibliographic": query,
            "rows": limit,
            "select": "DOI,title,author,published,URL",
        }
    )
    req = urllib.request.Request(
        url,
        headers={"Accept": "application/json", "User-Agent": "ResearchWorkspace/1.0"},
    )
    with urllib.request.urlopen(req, timeout=10) as response:
        raw = response.read(500_001)
    data = loads(raw.decode("utf-8"), max_bytes=500_000)
    items = data["message"]["items"]
    results = [
        {
            "doi": x.get("DOI"),
            "title": x.get("title", []),
            "author": x.get("author", []),
            "published": x.get("published"),
            "url": x.get("URL"),
        }
        for x in items[:limit]
    ]
    return {"query": query, "provider": "crossref", "results": results}


def apply_action(state, action, payload):
    """Validate and apply one transition without mutating caller-owned objects."""
    require_json(state)
    require_json(payload)
    _state(state)
    if (
        type(action) is not str
        or type(payload) is not dict
        or len(_bytes(payload)) > MAX_JSON
    ):
        raise ValueError("invalid action")
    state, payload = json_copy(state), json_copy(payload)
    if action == "source":
        _append(state, "sources", _source(payload))
    elif action == "propose":
        _keys(payload, ("source_id", "observations"))
        source = _find(state, "sources", payload["source_id"])
        if (
            type(payload["observations"]) is not list
            or not 1 <= len(payload["observations"]) <= 100
        ):
            raise ValueError("invalid proposals")
        for observation in payload["observations"]:
            _append(state, "observations", _proposal(source, observation))
    elif action == "review":
        _keys(payload, ("observation_id", "decision", "note", "actor", "time"))
        _find(state, "observations", payload["observation_id"])
        if (
            payload["decision"] not in ("accepted", "rejected")
            or type(payload["note"]) is not str
            or len(payload["note"]) > 5000
        ):
            raise ValueError("invalid review")
        _text(payload["actor"], "actor", 300)
        _text(payload["time"], "time", 100)
        _append(state, "reviews", payload)
    elif action == "compare":
        _keys(payload, ("left_id", "right_id"))
        if payload["left_id"] == payload["right_id"]:
            raise ValueError("distinct observations required")
        _append(
            state,
            "comparisons",
            _comparison(
                state,
                _find(state, "observations", payload["left_id"]),
                _find(state, "observations", payload["right_id"]),
            ),
        )
    elif action == "plan":
        _append(state, "plans", _plan(state, payload))
    elif action == "approve":
        _keys(payload, ("plan_id", "actor", "time"))
        plan = _find(state, "plans", payload["plan_id"])
        _current(state, plan)
        _text(payload["actor"], "actor", 300)
        _text(payload["time"], "time", 100)
        _append(
            state,
            "reviews",
            {
                **payload,
                "kind": "approval",
                "plan_digest": plan["id"],
                "scope": "execute this exact plan",
            },
        )
    elif action == "execute":
        _keys(payload, ("plan_id",))
        plan = _find(state, "plans", payload["plan_id"])
        _current(state, plan)
        approvals = [
            r
            for r in state["reviews"]
            if r.get("kind") == "approval"
            and r["plan_id"] == plan["id"]
            and r["plan_digest"] == plan["id"]
        ]
        if not approvals:
            raise ValueError("current human approval required")
        _append(state, "attempts", _execute(plan, approvals[-1]))
    elif action == "replay":
        _keys(payload, ("attempt_id",))
        attempt = _find(state, "attempts", payload["attempt_id"])
        _append(
            state,
            "attempts",
            _replay(_find(state, "plans", attempt["plan_id"]), attempt),
        )
    elif action == "search":
        _append(state, "searches", _search(payload))
    elif action == "import":
        if set(payload) == {"notebook_json"}:
            if type(payload["notebook_json"]) is not str:
                raise ValueError("invalid notebook encoding")
            notebook = loads(payload["notebook_json"], max_bytes=MAX_JSON)
        else:
            _keys(payload, ("notebook",))
            notebook = payload["notebook"]
        archive = _import(notebook)
        records = archive["manifest"]["records"]
        for source in records["sources"]:
            if not any(item["id"] == source["id"] for item in state["sources"]):
                _append(
                    state, "sources", {k: v for k, v in source.items() if k != "id"}
                )
        fields = (
            "method",
            "task",
            "dataset",
            "split",
            "metric",
            "metric_version",
            "direction",
            "cutoff",
            "aggregation",
            "unit",
            "value",
            "conditions",
            "evidence",
        )
        for observation in records["observations"]:
            matching = [
                item
                for item in state["sources"]
                if item["id"] == observation["source_id"]
            ]
            if matching and not any(
                item["id"] == observation["id"] for item in state["observations"]
            ):
                validated = _proposal(
                    matching[0], {key: observation[key] for key in fields}
                )
                if _record(validated) != observation:
                    raise ValueError("imported observation identity mismatch")
                _append(state, "observations", validated)
        _append(state, "imports", archive)
    elif action == "export":
        _keys(payload, ())
        return _export(state)
    else:
        raise ValueError("unknown action")
    _state(state)
    return state
