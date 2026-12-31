"""Run two unrelated, trusted engineering fixtures. No API, network or generated code."""

from __future__ import annotations

import argparse
import json
import platform
import sys
from pathlib import Path

from .contracts import InputRecord
from .profiles import (
    BuiltinSort,
    InsertionSort,
    SortProfile,
    TokenProfile,
    WhitespaceTokens,
    WordTokens,
    get_profile,
)
from .runner import run_trusted_fixture


def run_comparison(profile_id: str | None = None, *, inputs=None, references=None, methods=None) -> dict:
    if any(value is not None for value in (inputs, references, methods)):
        if profile_id is None or inputs is None or references is None or methods is None:
            raise ValueError("Caller comparisons require profile, inputs, references and methods")
        from .profiles import get_builtin

        profile = get_profile(profile_id)
        if type(methods) is not list or len(methods) < 2 or len(set(methods)) != len(methods):
            raise ValueError("At least two distinct builtin methods are required")
        records = [item if isinstance(item, InputRecord) else InputRecord(**item) for item in inputs]
        runs = [run_trusted_fixture(get_builtin(method, profile_id), profile, records, references) for method in methods]
        for run in runs:
            run["scope"] = "trusted_user_supplied_comparison_not_paper_reproduction"
        return {"schema_version": "1", "scope": "user_supplied_comparison", "not_a_paper_reproduction": True, "not_a_sandbox": True,
                "runtime": {"implementation": platform.python_implementation(), "python": platform.python_version(), "backend": "pyodide" if sys.platform == "emscripten" else "native_python"}, "runs": runs}
    if profile_id is not None:
        get_profile(profile_id)
        if profile_id not in (SortProfile.profile_id, TokenProfile.profile_id):
            raise ValueError("Profile requires caller-supplied inputs and references")
    sorting = [
        InputRecord("n1", [3, 1, 2]),
        InputRecord("n2", []),
        InputRecord("n3", [4, -1, 4, 0]),
    ]
    sort_refs = {"n1": [1, 2, 3], "n2": [], "n3": [-1, 0, 4, 4]}
    texts = [
        InputRecord("t1", "Hello, HELLO world!"),
        InputRecord("t2", "one two two"),
        InputRecord("t3", ""),
    ]
    text_refs = {"t1": ["hello", "world"], "t2": ["one", "two"], "t3": []}
    fixtures = (
        (SortProfile(), sorting, sort_refs, (BuiltinSort(), InsertionSort())),
        (TokenProfile(), texts, text_refs, (WhitespaceTokens(), WordTokens())),
    )
    runs = [
        run_trusted_fixture(module, profile, inputs, references)
        for profile, inputs, references, modules in fixtures
        if profile_id is None or profile.profile_id == profile_id
        for module in modules
    ]
    return {
        "schema_version": "1",
        "scope": "engineering_fixture",
        "not_a_paper_reproduction": True,
        "not_a_sandbox": True,
        "runtime": {
            "implementation": platform.python_implementation(),
            "python": platform.python_version(),
            "backend": "pyodide" if sys.platform == "emscripten" else "native_python",
        },
        "runs": runs,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--notebook", type=Path, help="Export the observed snapshot with unexecuted rerun cells")
    parser.add_argument("--profile", help="Run one registered engineering profile")
    args = parser.parse_args()
    result = run_comparison(args.profile)
    rendered = json.dumps(result, ensure_ascii=False, allow_nan=False, indent=2)
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(rendered + "\n", encoding="utf-8")
    if args.notebook:
        from .notebook import make_notebook

        args.notebook.parent.mkdir(parents=True, exist_ok=True)
        args.notebook.write_text(
            json.dumps(make_notebook(result), ensure_ascii=False, allow_nan=False, indent=2) + "\n",
            encoding="utf-8",
        )
    print(rendered)


if __name__ == "__main__":
    main()
