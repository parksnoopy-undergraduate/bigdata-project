import base64
import copy
import json
import subprocess
import sys
import unittest
from unittest.mock import patch

from bigdata_project.research.workflow import _record, apply_action, initial_state


def source(text="Score 75 percent on test split.", allowed=False):
    return {
        "name": "paper.txt",
        "media_type": "text/plain",
        "content_base64": base64.b64encode(text.encode()).decode(),
        "access_level": "fulltext",
        "redistribution_allowed": allowed,
    }


def proposal(quote="Score 75 percent", dataset="set", unit="percent", value="75"):
    return {
        "method": "A",
        "task": "classification",
        "dataset": dataset,
        "split": "test",
        "metric": "accuracy",
        "metric_version": "v1",
        "direction": "higher",
        "cutoff": "none",
        "aggregation": "mean",
        "unit": unit,
        "value": value,
        "conditions": {
            "preprocessing": {"role": "control", "state": "known", "value": "same"}
        },
        "evidence": [{"page": 1, "quote": quote}],
    }


def reviewed_state():
    state = apply_action(initial_state("Study"), "source", source())
    state = apply_action(
        state,
        "propose",
        {"source_id": state["sources"][0]["id"], "observations": [proposal()]},
    )
    observation = state["observations"][0]["id"]
    state = apply_action(
        state,
        "review",
        {
            "observation_id": observation,
            "decision": "accepted",
            "note": "checked",
            "actor": "researcher",
            "time": "2026-01-01",
        },
    )
    return state


def plan_payload(observations):
    return {
        "question": "Which sorting method agrees with references?",
        "profile": "numeric.sort/v1",
        "inputs": [
            {"case_id": "a", "payload": [2, 1]},
            {"case_id": "b", "payload": [3, 0]},
        ],
        "references": {"a": [1, 2], "b": [0, 3]},
        "methods": [
            {"id": "a", "kind": "builtin", "implementation": "builtin_sort"},
            {"id": "b", "kind": "builtin", "implementation": "insertion_sort"},
        ],
        "observation_ids": observations,
        "seed": 1,
        "timeout_seconds": 5,
        "memory_mb": 128,
    }


class ResearchTests(unittest.TestCase):
    def test_source_evidence_atomicity_and_normalization(self):
        state = apply_action(initial_state("Study"), "source", source())
        before = copy.deepcopy(state)
        with self.assertRaises(ValueError):
            apply_action(
                state,
                "propose",
                {
                    "source_id": state["sources"][0]["id"],
                    "observations": [proposal(), proposal("invented")],
                },
            )
        self.assertEqual(state, before)
        state = apply_action(
            state,
            "propose",
            {"source_id": state["sources"][0]["id"], "observations": [proposal()]},
        )
        self.assertEqual(state["sources"][0]["pages"][0]["page"], 1)
        self.assertEqual(
            state["observations"][0]["normalized"]["normalized_value"], "0.75"
        )
        bad = proposal()
        bad["evidence"][0]["page"] = True
        with self.assertRaises(ValueError):
            apply_action(
                state,
                "propose",
                {"source_id": state["sources"][0]["id"], "observations": [bad]},
            )

    def test_comparison_precedence_and_review(self):
        state = apply_action(initial_state("Study"), "source", source())
        second = proposal(dataset="other")
        second["conditions"] = {}
        state = apply_action(
            state,
            "propose",
            {
                "source_id": state["sources"][0]["id"],
                "observations": [proposal(), second],
            },
        )
        ids = [x["id"] for x in state["observations"]]
        state = apply_action(state, "compare", {"left_id": ids[0], "right_id": ids[1]})
        self.assertEqual(state["comparisons"][-1]["reported_result"], "not_comparable")
        self.assertEqual(state["comparisons"][-1]["controlled_retest"], "unknown")

    def test_plan_approval_execute_replay_and_stale_review(self):
        state = reviewed_state()
        observation = state["observations"][0]["id"]
        state = apply_action(state, "plan", plan_payload([observation]))
        plan = state["plans"][-1]["id"]
        with self.assertRaises(ValueError):
            apply_action(state, "execute", {"plan_id": plan})
        state = apply_action(
            state,
            "approve",
            {"plan_id": plan, "actor": "researcher", "time": "2026-01-01"},
        )
        state = apply_action(state, "execute", {"plan_id": plan})
        attempt = state["attempts"][-1]
        self.assertEqual(
            [x["status"] for x in attempt["results"]], ["succeeded", "succeeded"]
        )
        self.assertEqual(
            attempt["results"][0]["scoring"]["metrics"]["exact_case_fraction/v1"], 1
        )
        state = apply_action(state, "replay", {"attempt_id": attempt["id"]})
        self.assertEqual(state["attempts"][-1]["kind"], "replay")
        stale = apply_action(
            state,
            "review",
            {
                "observation_id": observation,
                "decision": "rejected",
                "note": "correction",
                "actor": "researcher",
                "time": "2026-01-02",
            },
        )
        with self.assertRaises(ValueError):
            apply_action(stale, "execute", {"plan_id": plan})
        tampered = copy.deepcopy(state)
        tampered["attempts"][0]["results"][0]["outputs"][0]["value"] = [2, 1]
        with self.assertRaises(ValueError):
            apply_action(tampered, "replay", {"attempt_id": attempt["id"]})

        # Reordering produces the same aggregate and per-case scores, but changes
        # the frozen output bytes and must not be accepted as the saved result.
        tampered = copy.deepcopy(state)
        saved = tampered["attempts"][0]
        saved["results"][0]["outputs"].reverse()
        tampered["attempts"][0] = _record({k: v for k, v in saved.items() if k != "id"})
        with self.assertRaises(ValueError):
            apply_action(
                tampered, "replay", {"attempt_id": tampered["attempts"][0]["id"]}
            )

    def test_candidate_boundary_records_outcome(self):
        payload = plan_payload([])
        payload["methods"][1] = {
            "id": "candidate",
            "kind": "python",
            "implementation": "def run(inputs):\n return [{'case_id': x['case_id'], 'value': sorted(x['payload'])} for x in inputs]\n",
        }
        state = apply_action(initial_state("Study"), "plan", payload)
        pid = state["plans"][0]["id"]
        state = apply_action(
            state, "approve", {"plan_id": pid, "actor": "researcher", "time": "now"}
        )
        state = apply_action(state, "execute", {"plan_id": pid})
        result = state["attempts"][0]["results"][1]
        if result["status"] == "succeeded":
            self.assertEqual(result["scoring"]["metrics"]["exact_case_fraction/v1"], 1)
        else:
            self.assertEqual(result["error"], "CandidateExecutionError")

    def test_retrieval_plan_execute_and_replay(self):
        payload = plan_payload([])
        payload["profile"] = "retrieval.rank/v1"
        payload["inputs"] = [
            {
                "case_id": "q",
                "payload": {
                    "query": "red fox",
                    "corpus": [
                        {"id": "1", "text": "red fox"},
                        {"id": "2", "text": "blue dog"},
                    ],
                },
            }
        ]
        payload["references"] = {"q": {"1": 2, "2": 0}}
        payload["methods"] = [
            {"id": "bm", "kind": "builtin", "implementation": "bm25/v1"},
            {"id": "prf", "kind": "builtin", "implementation": "bm25_prf_rrf/v1"},
        ]
        state = apply_action(initial_state("Study"), "plan", payload)
        pid = state["plans"][0]["id"]
        state = apply_action(
            state, "approve", {"plan_id": pid, "actor": "researcher", "time": "now"}
        )
        state = apply_action(state, "execute", {"plan_id": pid})
        attempt = state["attempts"][0]
        self.assertEqual(
            [x["status"] for x in attempt["results"]], ["succeeded", "succeeded"]
        )
        self.assertIn("ndcg_at_10/v1", attempt["results"][0]["scoring"]["metrics"])
        state = apply_action(state, "replay", {"attempt_id": attempt["id"]})
        self.assertEqual(len(state["attempts"][-1]["results"]), 2)

    def test_search_is_metadata_only(self):
        class Response:
            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def read(self, size):
                return json.dumps(
                    {"message": {"items": [{"DOI": "10.1/test", "title": ["Test"]}]}}
                ).encode()

        state = initial_state("Study")
        with patch(
            "bigdata_project.research.workflow.urllib.request.urlopen",
            return_value=Response(),
        ):
            result = apply_action(state, "search", {"query": "test", "limit": 1})
        self.assertEqual(result["searches"][0]["results"][0]["doi"], "10.1/test")
        self.assertEqual(result["sources"], [])

    def test_imported_evidence_is_locally_validated_and_unreviewed(self):
        state = apply_action(initial_state("Study"), "source", source(allowed=True))
        state = apply_action(
            state,
            "propose",
            {"source_id": state["sources"][0]["id"], "observations": [proposal()]},
        )
        oid = state["observations"][0]["id"]
        state = apply_action(
            state,
            "review",
            {
                "observation_id": oid,
                "decision": "accepted",
                "note": "checked",
                "actor": "researcher",
                "time": "now",
            },
        )
        notebook = apply_action(state, "export", {})
        imported = apply_action(initial_state("New"), "import", {"notebook": notebook})
        self.assertEqual(imported["observations"][0]["id"], oid)
        self.assertEqual(imported["reviews"], [])
        with self.assertRaises(ValueError):
            apply_action(imported, "plan", plan_payload([oid]))

    def test_notebook_untrusted_import_and_cli(self):
        state = reviewed_state()
        state = apply_action(state, "plan", plan_payload([]))
        pid = state["plans"][-1]["id"]
        state = apply_action(
            state, "approve", {"plan_id": pid, "actor": "researcher", "time": "now"}
        )
        notebook = apply_action(state, "export", {})
        self.assertEqual(
            notebook["metadata"]["research_workflow"]["records"]["sources"], []
        )
        notebook["cells"].append(
            {
                "cell_type": "code",
                "source": ["raise RuntimeError()"],
                "metadata": {},
                "outputs": [{"data": {"text/html": "<script>bad()</script>"}}],
            }
        )
        imported = apply_action(
            initial_state("Imported"), "import", {"notebook": notebook}
        )
        self.assertEqual(imported["plans"], [])
        self.assertEqual(imported["reviews"], [])
        self.assertNotIn("<script>", json.dumps(imported))
        with self.assertRaises(ValueError):
            apply_action(imported, "execute", {"plan_id": pid})
        tampered = copy.deepcopy(notebook)
        tampered["metadata"]["research_workflow"]["records"]["plans"][0]["question"] = (
            "tampered"
        )
        with self.assertRaises(ValueError):
            apply_action(initial_state("Imported"), "import", {"notebook": tampered})
        malformed = copy.deepcopy(notebook)
        malformed["metadata"]["research_workflow"]["records"]["plans"] = [
            _record({"nonsense": True})
        ]
        with self.assertRaises(ValueError):
            apply_action(initial_state("Imported"), "import", {"notebook": malformed})
        proc = subprocess.run(
            [sys.executable, "-m", "bigdata_project.research"],
            input=json.dumps({"state": state, "action": "export", "payload": {}}),
            capture_output=True,
            text=True,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn("notebook", json.loads(proc.stdout))
        bad = subprocess.run(
            [sys.executable, "-m", "bigdata_project.research"],
            input='{"state":{},"state":{}}',
            capture_output=True,
            text=True,
        )
        self.assertNotEqual(bad.returncode, 0)
        self.assertEqual(bad.stdout, "")

    def test_pdf_actual_text_when_available(self):
        try:
            from pypdf import PdfWriter
            from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject
        except ImportError:
            self.skipTest("pypdf not installed")
        import io

        writer = PdfWriter()
        page = writer.add_blank_page(width=200, height=200)
        font = DictionaryObject(
            {
                NameObject("/Type"): NameObject("/Font"),
                NameObject("/Subtype"): NameObject("/Type1"),
                NameObject("/BaseFont"): NameObject("/Helvetica"),
            }
        )
        page[NameObject("/Resources")] = DictionaryObject(
            {
                NameObject("/Font"): DictionaryObject(
                    {NameObject("/F1"): writer._add_object(font)}
                )
            }
        )
        content = DecodedStreamObject()
        content.set_data(b"BT /F1 12 Tf 20 100 Td (PDF evidence) Tj ET")
        page[NameObject("/Contents")] = writer._add_object(content)
        out = io.BytesIO()
        writer.write(out)
        payload = {
            **source(),
            "name": "paper.pdf",
            "media_type": "application/pdf",
            "content_base64": base64.b64encode(out.getvalue()).decode(),
        }
        state = apply_action(initial_state("Study"), "source", payload)
        self.assertIn("PDF evidence", state["sources"][0]["pages"][0]["text"])


if __name__ == "__main__":
    unittest.main()
