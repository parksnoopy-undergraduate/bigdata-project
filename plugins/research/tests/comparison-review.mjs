import assert from "node:assert/strict";
import { test } from "node:test";
import { compareStudies } from "../dist/comparison-review.js";
import { analyse, analyseResults } from "../dist/study-runtime.js";

const evidence = { source_id: "table", quote: "Fixture: test accuracy on A" };
const condition = (name, value, role = "control") => ({ name, role, state: "reported", value, evidence: [evidence] });

const study = () => ({
  methods: [{ id: "candidate", evidence, parameters: [] }, { id: "base", evidence, parameters: [] }],
  conditions: [condition("dataset", "A"), condition("task", "classification"), condition("model", "CNN"),
    condition("budget", 400), condition("preprocessing", "fixed"), condition("aggregation", "mean"),
    condition("metric_version", "v1"), condition("split", "test")], missing_parameters: [],
  reported_results: [{ method: "candidate", metric: "accuracy", unit: "%", value: 80, context: "top-1", evidence }],
});

test("a treatment difference is not a control mismatch or a verdict on feasibility", () => {
  const left = study(), right = study();
  left.methods[0].parameters.push(condition("lr", 0.01, "treatment"));
  right.methods[0].parameters.push(condition("lr", 0.1, "treatment"));
  right.reported_results[0].value = 90;
  const review = compareStudies(left, right);
  assert.match(review.direct, /Candidate/);
  assert.match(review.retest, /unverified/);
  assert.match(review.reasons.join(), /treatment variable/);
  left.methods[0].parameters[0].role = right.methods[0].parameters[0].role = "control";
  assert.match(compareStudies(left, right).direct, /not possible/);
});

test("explicit conflicts survive missing evidence and relabeling of required controls", () => {
  const right = study();
  right.conditions = [condition("dataset", "B", "treatment")];
  right.reported_results = [];
  const review = compareStudies(study(), right);
  assert.match(review.direct, /not possible/);
  assert.match(review.reasons.join(), /dataset/);
  assert.match(review.reasons.join(), /split/);
  assert.match(review.retest, /unverified/);
});

test("a shared dataset name or a shared unknown never establishes a match", () => {
  for (const change of [s => s.conditions.pop(), s => { s.conditions[0].evidence = []; },
    s => { s.reported_results[0].unit = ""; }, s => { s.reported_results[0].evidence = { ...evidence, quote: " " }; },
    s => { s.reported_results[0].metric = "NDCG@10"; }, s => { s.conditions[1].value = "unknown"; }]) {
    const plan = study();
    change(plan);
    assert.match(compareStudies(plan, structuredClone(plan)).direct, /on hold/);
  }
});

test("reject mismatched measurements and retain conflicting reports for review", () => {
  for (const [key, value] of Object.entries({ metric: "loss", unit: "fraction", context: "top-5" })) {
    const right = study();
    right.reported_results[0][key] = value;
    assert.match(compareStudies(study(), right).direct, /not possible/);
  }

  const right = study();
  right.reported_results.push({ ...right.reported_results[0], value: 81 });
  assert.match(compareStudies(study(), right).reasons.join(), /conflict/);
});

test("sensitivity uses the chosen reference in each variant and exact seed pairs", () => {
  const plan = study();

  const bundle = { seeds: [37, 11], reference: "base", metrics: [{ id: "error", kind: "mean_squared_error", margin: 10 }],
    variants: ["p", "q", "s", "t"].map(id => ({ id, kind: "pq".includes(id) ? "paper_protocol" : "stricter_controls" })) };

  const rows = Object.entries({ p: [2, 4], q: [-3, -1], s: [-2, -4], t: [-1e-14, -1e-14] }).flatMap(([variant, deltas]) =>
    bundle.seeds.flatMap((seed, i) => {
      const baseline = variant === "s" ? 50 : seed;

      return [{ variant, seed, method: "base", scores: { error: baseline } },
        { variant, seed, method: "candidate", scores: { error: baseline + deltas[i] } }];
    })).reverse();

  const { comparisons, sensitivity } = analyseResults(rows, plan, bundle);
  assert.deepEqual(analyse(rows, plan, bundle), comparisons);
  assert.ok(comparisons.every(c => c.conclusion === "insufficient_repetitions"));
  assert.deepEqual(comparisons.find(c => c.kind === "method" && c.variant === "p").paired_differences, [2, 4]);
  assert.deepEqual(sensitivity.map(c => [c.variant, c.controlled, c.reversed]),
    [["p", "s", true], ["p", "t", false], ["q", "s", false], ["q", "t", false]]);
  assert.deepEqual(sensitivity[0], { method: "candidate", metric: "error", variant: "p", controlled: "s", paper_delta: 3, strict_delta: -3, reversed: true });
  assert.throws(() => analyseResults(rows.slice(1), plan, bundle), /Incomplete paired/);
  assert.throws(() => analyseResults([...rows, rows[0]], plan, bundle), /Duplicate paired/);
});
