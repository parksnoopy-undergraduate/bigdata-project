"""Independent trusted scoring process; never executes a candidate."""

import json
import sys

from bigdata_project.core.strict_json import loads

from .workflow import MAX_JSON, _score


def main():
    try:
        data = sys.stdin.buffer.read(MAX_JSON + 1)
        request = loads(data.decode("utf-8"), max_bytes=MAX_JSON)
        if type(request) is not dict or set(request) != {"plan", "outputs"}:
            raise ValueError("invalid replay request")
        print(
            json.dumps(
                _score(request["plan"], request["outputs"]),
                allow_nan=False,
                separators=(",", ":"),
            )
        )
    except Exception as exc:
        print(type(exc).__name__, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
