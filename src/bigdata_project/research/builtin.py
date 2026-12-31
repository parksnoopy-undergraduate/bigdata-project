"""Run a registered trusted method in a bounded child process without references."""

import json
import sys
from dataclasses import asdict

from bigdata_project.core.contracts import InputRecord, RunContext
from bigdata_project.core.profiles import get_builtin
from bigdata_project.core.strict_json import loads


def main():
    try:
        data = sys.stdin.buffer.read(3_000_001)
        request = loads(data.decode("utf-8"), max_bytes=3_000_000)
        if type(request) is not dict or set(request) != {
            "profile",
            "implementation",
            "inputs",
            "seed",
        }:
            raise ValueError("invalid builtin request")
        module = get_builtin(request["implementation"], request["profile"])
        inputs = [InputRecord(**item) for item in request["inputs"]]
        context = RunContext("research", request["profile"], request["seed"])
        outputs = [asdict(item) for item in module.run(inputs, {}, context)]
        raw = json.dumps(
            outputs, ensure_ascii=False, allow_nan=False, separators=(",", ":")
        )
        if len(raw.encode()) > 1_000_000:
            raise ValueError("builtin output too large")
        print(raw)
    except Exception as exc:
        print(type(exc).__name__, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
