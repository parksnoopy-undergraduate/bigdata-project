"""Bounded strict-JSON workflow and PDF text extraction process boundary."""

import json
import sys

from bigdata_project.core.strict_json import loads

from .workflow import MAX_JSON, apply_action, pdf_pages

ERRORS = {
    "evidence quote not found on page": ("invalid_evidence", "The quote and page do not match the source text."),
    "current human approval required": ("approval_required", "A person must approve the current plan."),
    "observation requires acceptance": ("review_required", "A person must first accept the observation linked to this plan."),
    "evaluator identity changed": ("stale_plan", "The evaluator or runtime changed. Create and approve a new plan."),
    "observation review is no longer accepted": ("stale_plan", "The linked observation review changed. The previous plan cannot run."),
    "plan review dependencies changed": ("stale_plan", "Review history changed. Create and approve a new plan."),
    "document has no usable text or is too large; OCR unavailable": ("invalid_source", "No usable text was found or the source is too large. OCR for scanned PDFs is not supported."),
    "encrypted or oversized PDF": ("invalid_source", "Cannot add an encrypted PDF or one that exceeds the page limit."),
    "invalid source size": ("limit_exceeded", "The source must be nonempty and no larger than 2 MB."),
    "state too large": ("limit_exceeded", "This study has reached its record size limit. Export the record and start a new study."),
}


def main():
    try:
        if sys.platform == "linux":
            import resource

            resource.setrlimit(resource.RLIMIT_AS, (2 * 1024**3, 2 * 1024**3))
            resource.setrlimit(resource.RLIMIT_CPU, (170, 175))
            resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        if sys.argv[1:] == ["--pdf-text"]:
            raw = sys.stdin.buffer.read(16_000_001)
            if len(raw) > 16_000_000:
                raise ValueError("request too large")
            sys.stdout.buffer.write("\f".join(pdf_pages(raw)).encode("utf-8"))
            return 0
        raw = sys.stdin.buffer.read(MAX_JSON + 1)
        if len(raw) > MAX_JSON:
            raise ValueError("request too large")
        envelope = loads(raw.decode("utf-8"), max_bytes=MAX_JSON)
        if type(envelope) is not dict or set(envelope) not in (
            {"state", "action", "payload"},
            {"state", "action", "payload", "encoding"},
        ):
            raise ValueError("invalid envelope")
        opaque = "encoding" in envelope
        if opaque:
            if envelope["encoding"] != "python-json/v1" or type(envelope["state"]) is not str:
                raise ValueError("invalid state encoding")
            envelope["state"] = loads(envelope["state"], max_bytes=MAX_JSON)
        result = apply_action(
            envelope["state"], envelope["action"], envelope["payload"]
        )
        key = "notebook" if envelope["action"] == "export" else "state"
        if opaque:
            result = json.dumps(result, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
            key += "_json"
        output = json.dumps(
            {key: result}, ensure_ascii=False, allow_nan=False, separators=(",", ":")
        )
        if len(output.encode()) > MAX_JSON:
            raise ValueError("response too large")
        print(output)
    except Exception as exc:
        # Only constant, allowlisted diagnostics cross the subprocess boundary.
        code, message = ERRORS.get(str(exc), ("invalid_input", "Check the input format, source content and constraints of the selected task."))
        print(json.dumps({"code": code, "error": message}, ensure_ascii=False), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
