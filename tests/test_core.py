import ast
import json
import unittest
from decimal import Decimal

from bigdata_project.core.assembly import assemble_module
from bigdata_project.core.comparability import classify
from bigdata_project.core.contracts import (
    ComparisonModule,
    InputRecord,
    OutputRecord,
    require_json,
)
from bigdata_project.core.comparison import run_comparison
from bigdata_project.core.evaluation import evaluate_serialized
from bigdata_project.core.identity import execution_identity, sha256_bytes
from bigdata_project.core.normalization import normalize, relative_change
from bigdata_project.core.profiles import (
    BuiltinSort,
    SortProfile,
    TokenProfile,
    get_profile,
)
from bigdata_project.core.runner import run_trusted_fixture, validate_outputs
from bigdata_project.core.strict_json import loads


class ContractTests(unittest.TestCase):
    def test_serialized_candidate_outputs_use_trusted_evaluation(self):
        request = {
            "profile_id": SortProfile.profile_id,
            "inputs": [{"case_id": "a", "payload": [2, 1]}],
            "references": {"a": [1, 2]},
        }
        for output, score in (([1, 2], 1), ([2, 1], 0)):
            raw = json.dumps([{"case_id": "a", "value": output}])
            result = evaluate_serialized(json.dumps({**request, "raw_output": raw}))
            self.assertEqual(
                json.loads(result)["metrics"][SortProfile.metric_id], score
            )
        for raw in (
            '{"passed": true}',
            '[{"case_id":"a","value":[1,2],"score":1}]',
            '[{"case_id":"a","case_id":"a","value":[1,2]}]',
            '[{"case_id":"a","value":[NaN]}]',
        ):
            with self.subTest(raw=raw), self.assertRaises((TypeError, ValueError)):
                evaluate_serialized(json.dumps({**request, "raw_output": raw}))

    def test_abstract_class_cannot_instantiate(self):
        with self.assertRaises(TypeError):
            ComparisonModule()

    def test_nonfinite_rejected(self):
        for value in [float("nan"), float("inf"), {"nested": [float("-inf")]}]:
            with self.subTest(value=repr(value)), self.assertRaises(ValueError):
                require_json(value)

    def test_non_json_type_rejected(self):
        with self.assertRaises(TypeError):
            require_json({"value": object()})

    def test_non_string_keys_rejected(self):
        with self.assertRaises(TypeError):
            require_json({1: "x"})

    def test_unsafe_integer_rejected(self):
        with self.assertRaises(ValueError):
            require_json(2**53)

    def test_unknown_profile_rejected(self):
        with self.assertRaisesRegex(ValueError, "unsupported_profile"):
            get_profile("unregistered.task/v1")

    def test_bool_is_not_integer_for_sort(self):
        with self.assertRaises(ValueError):
            SortProfile().validate_input([True])

    def test_duplicate_outputs_rejected(self):
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            validate_outputs(
                [InputRecord("a", [])],
                [OutputRecord("a", []), OutputRecord("a", [])],
                SortProfile(),
            )

    def test_missing_outputs_rejected(self):
        with self.assertRaisesRegex(ValueError, "population"):
            validate_outputs([InputRecord("a", [])], [], SortProfile())

    def test_extra_outputs_rejected(self):
        with self.assertRaisesRegex(ValueError, "population"):
            validate_outputs(
                [InputRecord("a", [])],
                [OutputRecord("a", []), OutputRecord("b", [])],
                SortProfile(),
            )

    def test_wrong_output_type_rejected(self):
        with self.assertRaises(TypeError):
            validate_outputs(
                [InputRecord("a", [])], [{"case_id": "a", "value": []}], SortProfile()
            )

    def test_cross_profile_rejected(self):
        with self.assertRaisesRegex(ValueError, "Module/profile"):
            run_trusted_fixture(
                BuiltinSort(), TokenProfile(), [InputRecord("a", "x")], {"a": ["x"]}
            )

    def test_reference_population_rejected(self):
        with self.assertRaisesRegex(ValueError, "Reference population"):
            run_trusted_fixture(
                BuiltinSort(), SortProfile(), [InputRecord("a", [])], {}
            )

    def test_duplicate_input_rejected(self):
        with self.assertRaises(ValueError):
            run_trusted_fixture(
                BuiltinSort(),
                SortProfile(),
                [InputRecord("a", []), InputRecord("a", [])],
                {"a": []},
            )

    def test_empty_population_rejected(self):
        with self.assertRaises(ValueError):
            run_trusted_fixture(BuiltinSort(), SortProfile(), [], {})

    def test_evaluator_metric_contract(self):
        class InvalidEvaluator(SortProfile):
            def evaluate(self, outputs, references):
                return scores

        for scores in ({"invented/v1": 1}, {SortProfile.metric_id: "passed"}):
            with (
                self.subTest(scores=scores),
                self.assertRaises((ValueError, TypeError)),
            ):
                run_trusted_fixture(
                    BuiltinSort(), InvalidEvaluator(), [InputRecord("a", [])], {"a": []}
                )

    def test_input_mutation_does_not_leak(self):
        class MutatingTrustedFixture(BuiltinSort):
            def run(self, inputs, parameters, context):
                inputs[0].payload.sort()
                return [OutputRecord(inputs[0].case_id, inputs[0].payload)]

        original = [3, 1]
        run_trusted_fixture(
            MutatingTrustedFixture(),
            SortProfile(),
            [InputRecord("a", original)],
            {"a": [1, 3]},
        )
        self.assertEqual(original, [3, 1])


class NormalizationTests(unittest.TestCase):
    def test_percent_conversion(self):
        normalized = normalize("43.8", "percent")
        self.assertEqual(Decimal(normalized.normalized_value), Decimal("0.438"))
        self.assertEqual(normalized.raw_value, "43.8")
        self.assertEqual(normalized.raw_unit, "percent")

    def test_milliseconds_conversion(self):
        self.assertEqual(
            Decimal(normalize("240", "ms").normalized_value), Decimal("0.240")
        )

    def test_unknown_unit_rejected(self):
        with self.assertRaisesRegex(ValueError, "Unknown unit"):
            normalize("43.8", "unknown")

    def test_fraction_not_guessed(self):
        with self.assertRaises(ValueError):
            normalize("43.8", "fraction")

    def test_nan_rejected(self):
        with self.assertRaises(ValueError):
            normalize("NaN", "fraction")

    def test_negative_duration_rejected(self):
        with self.assertRaises(ValueError):
            normalize("-1", "ms")

    def test_zero_relative_undefined(self):
        self.assertIsNone(relative_change("0", "1"))

    def test_relative_change(self):
        self.assertEqual(Decimal(relative_change("0.4", "0.42")), Decimal("0.05"))


class ComparabilityTests(unittest.TestCase):
    def setUp(self):
        self.record = {
            "task_id": "task",
            "dataset_id": "data",
            "split": "test",
            "metric_id": "m",
            "metric_version": "1",
            "unit": "fraction",
            "aggregation": "macro",
            "preprocessing_id": "v1",
            "runtime_protocol_id": "protocol-1",
        }

    def test_same_conditions(self):
        self.assertEqual(
            classify(self.record, dict(self.record))["status"], "directly_comparable"
        )

    def test_unknown_not_equal(self):
        left = dict(self.record, split=None)
        self.assertEqual(classify(left, left)["status"], "insufficient_evidence")

    def test_different_metric_not_comparable(self):
        self.assertEqual(
            classify(self.record, dict(self.record, metric_id="other"))["status"],
            "not_comparable",
        )

    def test_different_data_requires_retest(self):
        self.assertEqual(
            classify(self.record, dict(self.record, dataset_id="different"))["status"],
            "controlled_retest_required",
        )


class BoundaryTests(unittest.TestCase):
    def test_assembler_generates_fixed_abc(self):
        source = assemble_module(
            "copy_method",
            "numeric.sort/v1",
            "return [OutputRecord(x.case_id, sorted(x.payload)) for x in inputs]",
        )
        tree = ast.parse(source)
        cls = tree.body[1]
        self.assertEqual(cls.bases[0].id, "ComparisonModule")
        run = cls.body[2]
        self.assertEqual(run.name, "run")
        self.assertEqual(
            [x.arg for x in run.args.args], ["self", "inputs", "parameters", "context"]
        )

    def test_missing_return_rejected(self):
        with self.assertRaises(ValueError):
            assemble_module("method", "numeric.sort/v1", "pass")

    def test_nested_return_not_counted(self):
        with self.assertRaises(ValueError):
            assemble_module("method", "numeric.sort/v1", "def helper():\n    return []")

    def test_bad_syntax_rejected(self):
        with self.assertRaises(SyntaxError):
            assemble_module("method", "numeric.sort/v1", "return [")

    def test_class_id_injection_rejected(self):
        with self.assertRaises(ValueError):
            assemble_module("x;print(1)", "numeric.sort/v1", "return []")

    def test_nested_json_duplicate_rejected(self):
        with self.assertRaises(ValueError):
            loads('{"a":{"x":1,"x":2}}')

    def test_json_nonfinite_rejected(self):
        with self.assertRaises(ValueError):
            loads('{"a":NaN}')

    def test_exponent_overflow_rejected(self):
        with self.assertRaises(ValueError):
            loads('{"a":1e9999}')

    def test_json_size_limit(self):
        with self.assertRaises(ValueError):
            loads('{"a":"long"}', max_bytes=2)

    def test_json_valid(self):
        self.assertEqual(loads('{"a":[1,true,null]}'), {"a": [1, True, None]})

    def test_model_change_does_not_change_execution_identity(self):
        plan = {"profile_id": "numeric.sort/v1", "code_sha256": "fixed"}
        self.assertEqual(
            execution_identity(plan, {"model": "first"}),
            execution_identity(plan, {"model": "second"}),
        )

    def test_code_change_changes_execution_identity(self):
        self.assertNotEqual(
            execution_identity({"code_sha256": "old"}),
            execution_identity({"code_sha256": "new"}),
        )

    def test_bytes_are_hash_boundary(self):
        self.assertNotEqual(sha256_bytes(b'{"x":1}'), sha256_bytes(b'{ "x": 1 }'))


class ComparisonTests(unittest.TestCase):
    def test_profile_selection(self):
        for profile_id in (SortProfile.profile_id, TokenProfile.profile_id):
            with self.subTest(profile_id=profile_id):
                runs = run_comparison(profile_id)["runs"]
                self.assertEqual(len(runs), 2)
                self.assertEqual({run["profile_id"] for run in runs}, {profile_id})
        with self.assertRaisesRegex(ValueError, "unsupported_profile"):
            run_comparison("unsupported/v1")

    def test_two_profiles_same_runner(self):
        result = run_comparison()
        self.assertEqual(len(result["runs"]), 4)
        self.assertEqual(
            {x["profile_id"] for x in result["runs"]},
            {"numeric.sort/v1", "text.unique_tokens/v1"},
        )
        self.assertTrue(result["not_a_paper_reproduction"])
        self.assertTrue(result["not_a_sandbox"])

    def test_sort_outputs_agree(self):
        result = run_comparison()["runs"]
        self.assertEqual(result[0]["outputs"], result[1]["outputs"])
        self.assertEqual(list(result[0]["metrics"].values()), [1.0])

    def test_text_profile_exposes_actual_difference(self):
        result = run_comparison()["runs"]
        self.assertAlmostEqual(result[2]["metrics"][TokenProfile.metric_id], 2 / 3)
        self.assertEqual(list(result[3]["metrics"].values()), [1.0])


class RetrievalTests(unittest.TestCase):
    def setUp(self):
        self.inputs = [{"case_id": "q", "payload": {"query": "apple", "corpus": [
            {"id": "a", "text": "apple apple"}, {"id": "b", "text": "banana"}, {"id": "c", "text": "apple banana"}]}}]
        self.refs = {"q": {"a": 3, "b": 0, "c": 1}}

    def test_builtins_and_caller_comparison(self):
        result = run_comparison("retrieval.rank/v1", inputs=self.inputs, references=self.refs, methods=["bm25/v1", "bm25_prf_rrf/v1"])
        self.assertEqual(result["scope"], "user_supplied_comparison")
        self.assertEqual(len({run["run_id"] for run in result["runs"]}), 2)
        self.assertEqual(result["runs"][0]["outputs"][0]["value"][0], "a")
        self.assertEqual(result["runs"][0]["metrics"]["ndcg_at_10/v1"], 1.0)

    def test_ndcg_and_validation(self):
        request = {"profile_id": "retrieval.rank/v1", "inputs": self.inputs, "references": self.refs}
        request["raw_output"] = json.dumps([{"case_id": "q", "value": ["b", "a", "c"]}])
        result = json.loads(evaluate_serialized(json.dumps(request)))
        import math
        expected = (7 / math.log2(3) + 1 / math.log2(4)) / (7 + 1 / math.log2(3))
        self.assertAlmostEqual(result["metrics"]["ndcg_at_10/v1"], expected)
        for ranking in (["a", "a"], ["unknown"]):
            request["raw_output"] = json.dumps([{"case_id": "q", "value": ranking}])
            with self.assertRaises(ValueError):
                evaluate_serialized(json.dumps(request))
        request["raw_output"] = json.dumps([{"case_id": "q", "value": []}])
        request["references"] = {"q": {"unknown": 1}}
        with self.assertRaises(ValueError):
            evaluate_serialized(json.dumps(request))


if __name__ == "__main__":
    unittest.main()
