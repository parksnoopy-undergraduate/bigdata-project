import assert from "node:assert/strict";
import { test } from "node:test";
import { submissionSchema, parseSource, validateBundle, validateStudy } from "../dist/study-paper.js";
import { verifyStudy } from "../dist/verification.js";
import { reviewSurface } from "../dist/review.js";

test("group related questions but never resolve a contradictory budget by consent", () => {
  const { audit, bundle, study } = fixture();
  study.claims[0].text = "Adam accuracy was 15%";
  study.claims.push({ ...study.claims[0], text: "Adam accuracy was 16%" });
  const initial = reviewSurface("id", 0, "plan", audit(), []);
  assert.equal(initial.remaining, 1);
  assert.ok(initial.messages[1].updateComponents.components[1].related.length);
  const history = [{ finding_id: initial.next, decision: "adapt", review_sha256: initial.digest }];
  assert.equal(reviewSurface("id", 0, "plan", audit(), history).ready, true);
  bundle.variants[0].deviations.push("800 minibatch updates instead of full training");
  assert.throws(() => reviewSurface("id", 0, "plan", audit(), history));
  const blocked = reviewSurface("id", 0, "plan", audit(), []);
  assert.equal(blocked.ready, false);
  assert.equal(blocked.next, undefined);
});

const assessment = { status: "supported", reason: "The source lists the score for the named method." };

function fixture() {
  const source = parseSource(`<p>SGD and Adam used 1,000 steps. SGD learning rate = 1e−2; Adam learning rate = .001.</p>
    <p>SGD accuracy was 91.50%; Adam accuracy was 92%.</p>`, "https://example.org/fixture");

  const evidence = { source_id: source.blocks[0].id, quote: "SGD and Adam" };
  const result = { source_id: source.blocks[1].id, quote: "SGD accuracy" };
  const reported = (name, value) => ({ name, value, state: "reported", role: "control", evidence: [evidence] });

  const study = validateStudy({ title: "Optimizer comparison", question: "Which optimizer scores higher?",
    claims: [{ text: "Adam accuracy was 92%", evidence: result, assessment }],
    methods: ["sgd", "adam"].map((id, i) => ({ id, name: id.toUpperCase(), evidence,
      parameters: [reported("lr", [0.01, 0.001][i])] })), conditions: [reported("steps", 1000)],
    reported_results: ["sgd", "adam"].map((method, i) => ({ method, metric: "accuracy", value: [91.5, 92][i],
      unit: "%", context: "test", evidence: result, assessment })), coverage: { evidence: [evidence], exclusions: [] },
    stricter_controls: [{ name: "deterministic", value: true, rationale: "Reduce kernel variation" }], missing_parameters: [] }, source);

  const bundle = validateBundle({ protocol: "steps = config['steps']", methods: "lr = config['method_parameters']['lr']",
    config: { steps: 1000 }, method_config: { sgd: { lr: 0.01 }, adam: { lr: 0.001 } }, assets: [], seeds: [1, 2, 3],
    variants: [{ id: "original", kind: "paper_protocol", parameters: {}, deviations: [] },
      { id: "strict", kind: "stricter_controls", parameters: { deterministic: true }, deviations: [] }],
    metrics: [{ id: "accuracy", kind: "accuracy", margin: 0.01, rationale: "One percentage point" }],
    fidelity: "paper_protocol", limitations: ["Software fixture"] });

  return { study, bundle, source, audit: () => verifyStudy(study, bundle, source) };
}

test("new submissions require assessments; archived omissions and uncertain results need review", () => {
  const { study, audit } = fixture();
  assert.ok(submissionSchema.safeParse(study).success);
  delete study.claims[0].assessment;
  assert.equal(submissionSchema.safeParse(study).success, false);
  study.reported_results[0].assessment = { status: "uncertain", reason: "Ambiguous cohort" };
  const findings = audit();
  assert.deepEqual(findings.map(f => f.id), ["claims.0.assessment", "reported_results.0.assessment"]);
  assert.match(findings[1].detail, /Ambiguous cohort/);
  assert.equal(reviewSurface("id", 0, "plan", findings, []).ready, false);
});

test("same-block corroboration accepts grouped steps, exponent, leading decimal and percent", () => {
  const { audit, source } = fixture();
  assert.deepEqual(audit(), []);
  source.blocks[0].text = source.blocks[0].text.replace("1e−2", "1 × 10^−2");
  assert.deepEqual(audit(), []);
});

test("claim numbers do not match substrings, reversed signs, rounded digits, other methods or units", () => {
  const { study, audit } = fixture();

  for (const value of ["2%", "−92%", "92.000000000000001%", "91.5%", "92"]) {
    study.claims[0].text = `Adam accuracy was ${value}`;
    assert.ok(audit().some(f => f.id === "claims.0.numbers" && f.level === "ask"), value);
  }
});

test("review follows metric assignments, not just the set of numbers", () => {
  const { study, source, audit, bundle } = fixture();
  bundle.metrics = ["precision", "recall"].map(id => ({ ...bundle.metrics[0], id }));
  const quote = "Precision and recall were 87% and 63%, respectively.";
  source.blocks[1].text += ` ${quote}`;
  study.claims = ["Recall was 63% and precision was 87%.", "Recall was 87% and precision was 63%."]
    .map(text => ({ text, assessment, evidence: { source_id: source.blocks[1].id, quote } }));
  const findings = audit().filter(f => f.field.startsWith("claims."));

  assert.deepEqual(findings.map(f => f.id), ["claims.1.binding"]);
  assert.equal(reviewSurface("id", 0, "plan", findings, []).ready, false);
});

test("a number from another parameter or optimizer is not evidence, nor is a different block", () => {
  const { study, source, audit } = fixture();
  source.blocks[0].text = "SGD and Adam used 1,000 steps. SGD momentum = 0.01; Adam learning rate = .001.";
  source.blocks[1].text += " SGD learning rate = .01.";
  study.methods[1].parameters[0].value = 0.01;
  assert.deepEqual(audit().filter(f => f.id.endsWith(".attribution")).map(f => f.field),
    ["methods.0.parameters.0", "methods.1.parameters.0"]);
});

test("omitted results include partial omissions but not unrelated counts", () => {
  const { study, source, audit } = fixture();
  study.reported_results.pop();
  assert.match(audit().find(f => f.id === "reported_results.omission").evidence.quote, /Adam accuracy/);
  study.reported_results = [];
  study.claims[0].text = "SGD accuracy";
  source.blocks[1].text = "SGD accuracy was evaluated on 100 examples.";
  assert.deepEqual(audit(), []);
});

test("uncertainty stays reviewable; broken citations and explicit fidelity contradictions block", () => {
  const { study, bundle, audit } = fixture();
  study.claims[0].evidence.quote = "not in this paper";
  study.conditions[0].state = "conflicting";
  bundle.method_config.sgd.lr = 0.2;
  bundle.seeds = [1, 2];
  bundle.variants[1].parameters = {};
  bundle.methods = "steps = 8";
  const findings = audit();
  assert.deepEqual(audit(), findings);
  assert.equal(new Set(findings.map(f => f.id)).size, findings.length);
  assert.deepEqual(findings.filter(f => f.level === "block").map(f => f.id), ["claims.0.citation", "methods.0.parameters.0.config"]);

  for (const id of ["conditions.0.state", "variants.strict.identical", "config.steps.literal", "method_config.sgd.unused"]) {
    assert.ok(findings.some(f => f.id === id && f.level === "ask"), id);
  }

  assert.ok(findings.some(f => f.id === "seeds.limited" && f.level === "info"));
  bundle.fidelity = "adapted_experiment";
  assert.ok(audit().some(f => f.id === "methods.0.parameters.0.config" && f.level === "ask"));
});

test("distinct scopes, unsupported settings and seed overrides require review, not semantic rejection", () => {
  const { bundle, study, source, audit } = fixture();
  source.blocks[0].text += " SGD learning rate = .02 for warmup.";
  bundle.method_config.adam.steps = 7;
  bundle.methods += "\ntorch.manual_seed(42)";
  bundle.variants[0].parameters.steps = 500;
  study.claims[0].text = "Adam accuracy was not 92%";
  study.claims[0].assessment = { status: "conflicting", reason: "Negation reverses the cited result" };
  const findings = audit();
  assert.ok(findings.every(f => f.level === "ask"));

  for (const id of ["methods.0.parameters.0.conflict", "method_config.adam.keys", "variants.original.steps", "seeds.constant", "claims.0.assessment"]) {
    assert.ok(findings.some(f => f.id === id), id);
  }
});

test("shared settings cannot shadow method inputs supplied by the worker", () => {
  const { bundle, audit } = fixture();

  for (const key of ["method", "inputs", "seed", "variant", "method_parameters"]) {
    bundle.config = { steps: 1000, [key]: {} };
    const findings = audit();
    assert.ok(findings.some(f => f.id === "config.reserved" && f.level === "block" && f.detail.includes(key)));
    assert.equal(reviewSurface("id", 0, "plan", findings, []).ready, false);
  }

  bundle.config = { steps: 1000, preprocessing: { seed: 17 } };
  assert.deepEqual(audit(), []);
});

test("plain code comments do not count as settings or seed overrides; forwarded parameters are allowed", () => {
  const { bundle, audit } = fixture();
  bundle.methods = "train(**config['method_parameters']) # torch.manual_seed(42)\n# steps = 5";
  assert.deepEqual(audit(), []);
  bundle.methods = "train() # config['method_parameters']";
  assert.ok(audit().some(f => f.id === "method_config.adam.unused"));
});