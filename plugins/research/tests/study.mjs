import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { Context } from "@deepseek-ai/cordis";
import LocalSubprocess from "@deepseek-ai/dsh-subprocess-local";
import { reviewPassages } from "../dist/notation.js";
import { reviewSurface } from "../dist/review.js";
import { validateDraft, parseSource, parseTextBody, publicBytes, sha, validateBundle, validateStudy } from "../dist/study-paper.js";
import { analyse, collectAssets, executeStudy, executionIdentity, score, syntaxBundle } from "../dist/study-runtime.js";

const root = resolve(".");
const source = parseSource("<h1>SOFTWARE FIXTURE</h1><p>Compare three synthetic update rules; the reported dataset is deliberately unspecified.</p>", "https://example.org/unregistered-paper");
const evidence = { source_id: source.blocks[1].id, quote: source.blocks[1].text };

function fixture() {
  const plan = validateStudy({ title: "SOFTWARE FIXTURE — not a paper reproduction", question: "Does the generic execution grid work?",
    claims: [{ text: "A software fixture, not a scientific claim", evidence }],
    methods: ["alpha", "beta", "gamma"].map(id => ({ id, name: `Synthetic ${id}`, evidence, parameters: [] })),
    conditions: [{ name: "dataset", role: "control", state: "not_reported", value: null, evidence: [] }],
    reported_results: [], coverage: { evidence: [evidence], exclusions: [] },
    stricter_controls: [{ name: "determinism", value: true, rationale: "Exercise the stricter variant." }], missing_parameters: ["This is synthetic test data."] }, source);

  const protocol = `import os, socket, subprocess
from pathlib import Path
import torch

def prepare(config, assets, output_directory):
    assert os.environ.get('STUDY_DUMMY_SECRET') is None
    if assets:
        assert Path(assets['fixture_data']).read_text() == 'SOFTWARE FIXTURE ASSET'
    assert not Path('/work/references.json').exists()
    try:
        subprocess.run(['/usr/bin/true'], check=True)
    except PermissionError:
        pass
    else:
        raise AssertionError('External execution was not blocked')
    connection = socket.socket()
    connection.settimeout(1)
    assert connection.connect_ex(('127.0.0.1', 443)) != 0
    connection.close()
    return {'inputs': {'x': [[1.,0.],[0.,1.]], 'y': [[1.],[0.]]},
            'references': {'error': [{'case_id':'a','value':1.},{'case_id':'b','value':0.}]}}

def build_model(config, inputs, device):
    return torch.nn.Linear(2,1,device=device)

def initialise(config, inputs, device):
    model = build_model(config, inputs, device)
    optimizer = torch.optim.SGD(model.parameters(), lr=0.01)
    optimizer.zero_grad()
    loss = (model(torch.tensor(inputs['x'],device=device))-torch.tensor(inputs['y'],device=device)).square().mean()
    loss.backward()
    optimizer.step()
    return model

def predict(model, inputs, config, device):
    values = model(torch.tensor(inputs['x'],device=device)).detach().flatten().tolist()
    return {'error': [{'case_id': key, 'value': value} for key,value in zip(['a','b'],values)]}
`;

  const methods = `from pathlib import Path
import torch

def run(model, request, device):
    assert not Path('/assets').exists()
    assert not Path('/work/references.json').exists()
    inputs=request['inputs']
    lr=request['method_parameters']['lr']
    assert lr == {'alpha': 0.01, 'beta': 0.02, 'gamma': 0.03}[request['method']]
    assert request['seed'] in (11, 37) and request['variant']['id'] in ('reported', 'controlled')
    assert request['shared_setting'] == 17
    optimizer=torch.optim.SGD(model.parameters(),lr=lr)
    optimizer.zero_grad()
    loss=(model(torch.tensor(inputs['x'],device=device))-torch.tensor(inputs['y'],device=device)).square().mean()
    loss.backward()
    optimizer.step()
    return model
`;

  const bundle = validateBundle({ protocol, methods, assets: [], config: { shared_setting: 17 }, seeds: [11, 37], reference: "alpha",
    method_config: { alpha: { lr: 0.01 }, beta: { lr: 0.02 }, gamma: { lr: 0.03 } },
    variants: [{ id: "reported", kind: "paper_protocol", parameters: {}, deviations: ["Synthetic test fixture"] },
      { id: "controlled", kind: "stricter_controls", parameters: { deterministic: true }, deviations: ["Synthetic test fixture"] }],
    metrics: [{ id: "error", kind: "mean_squared_error", margin: 0.1, rationale: "Software fixture only; no scientific inference." }],
    fidelity: "adapted_experiment", limitations: ["Synthetic fixture; does not validate any paper implementation."] });

  return { plan, bundle };
}

test("unregistered sources, exact citations, missing values and arbitrary method identities", () => {
  const { plan, bundle } = fixture();
  assert.equal(plan.methods.length, 3);
  assert.equal(plan.conditions[0].value, null);
  const wrong = structuredClone(plan); wrong.methods[0].evidence.quote = "forged";
  assert.throws(() => validateStudy(wrong, source), /Unverified source quote/);
  wrong.methods[0].evidence.quote = "   ";
  assert.throws(() => validateStudy(wrong, source), /Unverified source quote/);
  const invented = structuredClone(plan); invented.conditions[0].value = 32;
  assert.throws(() => validateStudy(invented, source), /Unreported parameters/);
  const duplicate = structuredClone(plan); duplicate.methods[1].id = duplicate.methods[0].id;
  assert.throws(() => validateStudy(duplicate, source), /Duplicate method/);
  const fidelity = structuredClone(bundle); fidelity.fidelity = "paper_protocol";
  assert.throws(() => validateBundle(fidelity), /cannot claim paper fidelity/);
  const table = parseSource('<table><tr><th rowspan="2">Method</th><th colspan="2">Models</th></tr><tr><th>A</th><th>B</th></tr><tr><td>X</td><td>7</td><td>9</td></tr></table>', source.url);
  assert.match(table.blocks[0].text, /row 1: \[0\] Method \| \[1\] A \| \[2\] B/);
});

test("cited notation stays bound to its defining passage", () => {
  const paper = parseSource(String.raw`<p>Let <math alttext="\theta"><mi>θ</mi></math> denote the angle.</p>
    <p>Let <math><semantics><msub><mi>θ</mi><mi>i</mi></msub><annotation encoding="application/x-tex">\theta_i</annotation></semantics></math> denote the angle at observation i.</p>`, source.url);

  const [first, second] = paper.blocks;
  assert.equal(first.text, String.raw`Let \(\theta\) denote the angle.`);
  assert.equal(second.text, String.raw`Let \(\theta_i\) denote the angle at observation i.`);
  const definition = `${"Introductory text ".repeat(10)}${String.raw`\(a. b\)`}. `;
  assert.deepEqual(reviewPassages(definition + second.text), [definition, second.text]);

  const field = value => validateDraft({ conditions: [{ name: "angle", role: "control", state: "reported", value,
    evidence: [{ source_id: first.id, quote: first.text }] }] }, paper);

  assert.doesNotThrow(() => field(first.text));
  assert.throws(() => field(second.text), /original formula/);
  assert.throws(() => field(first.text.replace("angle", "radius")), /defining sentence/);
  assert.throws(() => field({ definition: "θ_i" }), /bare mathematical notation/);

  const claims = ["θ_i", "θ_j"].map(text => ({ text, evidence: { source_id: first.id, quote: first.text } }));
  assert.throws(() => validateDraft({ claims }, paper), /claims\[0\]\.text .*claims\[1\]\.text/u);
  claims[0].text = first.text;
  assert.throws(() => validateDraft({ claims }, paper), /Fix 1 notation field.*claims\[1\]\.text/u);
});

// Replay real captures without inferring scientific support or asking the provider.
test("full-text corpus preserves citations and rejects altered evidence", { skip: !process.env.RESEARCH_CAPTURE_BATCH }, async () => {
  const batch = resolve(process.env.RESEARCH_CAPTURE_BATCH);
  const [manifest] = (await readFile(join(batch, "runs.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
  const ids = manifest.queue.slice(1);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.length > 0);
  const rows = [];

  for (const id of ids) {
    assert.match(id, /^\d{4}\.\d{4,5}v\d+$/u);
    const paper = JSON.parse(await readFile(join(batch, "..", "corpus", `${id}.json`), "utf8"));
    assert.equal(paper.url, `https://arxiv.org/${paper.format}/${id}`);
    const parsed = paper.format === "html" ? parseSource(paper.body, paper.url) : parseTextBody(paper.body, paper.url, paper.sha256);
    assert.deepEqual(parsed.blocks, paper.blocks);
    assert.equal(parsed.sha256, paper.sha256);
    assert.equal(new Set(parsed.blocks.map(b => b.id)).size, parsed.blocks.length);
    let math = 0;

    for (const block of parsed.blocks) {
      const passages = reviewPassages(block.text);
      assert.equal(passages.join(""), block.text);
      assert.ok(passages.every(passage => passage.trim() && block.text.includes(passage)));
      const quote = block.text.slice(0, 1900);
      const citation = { source_id: block.id, quote };

      const validate = (reference, text = quote) => validateDraft({ claims: [{ text, evidence: reference,
        assessment: { status: "uncertain", reason: "Testing citation location only." } }] }, parsed);

      validate(citation);
      assert.throws(() => validate({ ...citation, source_id: "missing:block" }), /Unverified/);

      assert.throws(() => validate({ ...citation, quote: `${quote} [invalid test suffix]` }), /Unverified/);

      if (/\\\(.*?\\\)|\\\[.*?\\\]/u.test(quote)) {
        assert.throws(() => validate(citation, quote.replace(/\\[([]/u, match => `${match}z_{new}`)), /notation field/);
        math++;
      }
    }

    const blocks = parsed.blocks.length;
    assert.ok(blocks > 0);

    rows.push({ id, format: paper.format, digest: paper.sha256, blocks, exact: blocks, badAnchors: blocks, badQuotes: blocks, math });
  }

  const totals = Object.fromEntries(["blocks", "exact", "badAnchors", "badQuotes", "math"].map(key => [key, rows.reduce((sum, row) => sum + row[key], 0)]));
  console.log({ papers: rows.length, totals });
  await writeFile(join(batch, "corpus-validation.json"), JSON.stringify({ rows, totals }, null, 2), { mode: 0o600 });
});

test("independent scorer checks identities and tied ROC thresholds", () => {
  const metrics = [{ id: "x", kind: "accuracy", margin: 0.1, rationale: "fixture" }];
  assert.deepEqual(score({ x: [{ case_id: "a", value: 1 }, { case_id: "b", value: 0 }] }, { x: [{ case_id: "a", value: 1 }, { case_id: "b", value: 1 }] }, metrics), { x: 0.5 });
  assert.throws(() => score({ x: [{ case_id: "a", value: 1 }, { case_id: "a", value: 1 }] }, { x: [{ case_id: "a", value: 1 }, { case_id: "b", value: 1 }] }, metrics), /population mismatch/);
  const references = { x: Array.from({ length: 101 }, (_,i) => ({ case_id: `${i}`, value: i === 100 ? 1 : 0 })) };
  const tied = { x: references.x.map(p => ({ ...p, value: 0 })) };
  assert.equal(score(tied, references, [{ ...metrics[0], kind: "tpr_at_fpr" }]).x, 0);
  const { plan, bundle } = fixture();
  assert.throws(() => analyse([], plan, bundle), /Incomplete paired/);

  const measurements = ["alpha", "beta", "gamma"].flatMap(method => ["reported", "controlled"].flatMap(variant =>
    [11, 37].map(seed => ({ method, variant, seed, scores: { error: method === "beta" ? 0.5 : 1 },
      initial_sha256: "0".repeat(64), checkpoint_sha256: "1".repeat(64) }))));

  const comparisons = analyse(measurements, plan, bundle);
  const paired = comparisons.find(c => c.kind === "method" && c.method === "beta");
  assert.equal(paired.reference, "alpha");
  assert.equal(paired.mean_difference, -0.5);
  assert.equal(paired.conclusion, "insufficient_repetitions");
});

test("bootstrap intervals do not collapse for few paired repetitions", () => {
  const { plan, bundle } = fixture();

  const measurements = plan.methods.flatMap(method => bundle.variants.flatMap(variant =>
    bundle.seeds.map((seed, index) => ({ method: method.id, variant: variant.id, seed,
      scores: { error: method.id === "beta" ? 1 - [0.1, 0.5][index] : 1 },
      initial_sha256: "0".repeat(64), checkpoint_sha256: "1".repeat(64) }))));

  const paired = analyse(measurements, plan, bundle).find(comparison => comparison.kind === "method" && comparison.method === "beta");

  assert.ok(Math.abs(paired.paired_differences[0] + 0.1) < 1e-9 && Math.abs(paired.paired_differences[1] + 0.5) < 1e-9);
  assert.ok(paired.bootstrap_95[0] >= -0.5 - 1e-9 && paired.bootstrap_95[1] <= -0.1 + 1e-9 && paired.bootstrap_95[0] <= paired.mean_difference);
  assert.ok(paired.bootstrap_95[1] > paired.bootstrap_95[0], `interval collapsed to ${paired.bootstrap_95}`);
});

test("source acquisition rejects loopback before connecting", async () => {
  await assert.rejects(publicBytes("https://127.0.0.1/private", AbortSignal.timeout(3000), 1024), /Private or reserved/);
});

test("PDF text becomes page-anchored citable blocks", () => {
  const text = "Abstract\n\nThis is a sufficiently long paragraph about mixup training that can be quoted exactly.\n\n\fPage two\n\nAnother long paragraph on the second page describing empirical risk minimisation experiments.";
  const parsed = parseTextBody(text, "https://example.org/paper.pdf", "0".repeat(64));
  assert.equal(parsed.format, "pdf");
  assert.equal(parsed.blocks[0].id, "0:p1");
  assert.match(parsed.blocks[0].text, /mixup training/);
  assert.ok(parsed.blocks.some(block => block.id.endsWith(":p2")));
});

test("generic grid performs real GPU updates and independent checkpoint replay", { skip: process.env.STUDY_VERIFY_GPU !== "1" }, async () => {
  const parent = join(root, ".research/study-verification"); await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(join(parent, "gpu-"));
  const { plan, bundle } = fixture();
  const ctx = new Context(); await ctx.plugin(LocalSubprocess).await();
  const cache = join(directory, "cache");
  await mkdir(cache);
  const content = "SOFTWARE FIXTURE ASSET";
  bundle.assets = [{ id: "fixture_data", url: "https://example.org/fixture-data", sha256: sha(content) }];
  await writeFile(join(cache, sha(content)), content);
  await collectAssets(directory, bundle.assets, cache, AbortSignal.timeout(5000), async () => {});
  process.env.STUDY_DUMMY_SECRET = "DUMMY-TEST-ONLY";

  try {
    await syntaxBundle(ctx, join(directory, "bundle"), bundle, AbortSignal.timeout(20000));
    const runtime = await executionIdentity();
    const envelope = JSON.stringify({ study: plan, bundle, runtime_sha256: runtime });
    await writeFile(join(directory, "plan.json"), envelope);
    await assert.rejects(executeStudy(ctx, directory, plan, bundle, AbortSignal.timeout(5000), async () => {}), /ENOENT/);
    await writeFile(join(directory, "approval.json"), JSON.stringify({ actor: "software-fixture-not-human", plan_sha256: "0".repeat(64), runtime_sha256: runtime }));
    await assert.rejects(executeStudy(ctx, directory, plan, bundle, AbortSignal.timeout(5000), async () => {}), /Approval is stale/);
    const review = reviewSurface("software-fixture", 0, sha(envelope), [], []);
    await writeFile(join(directory, "approval.json"), JSON.stringify({ actor: "software-fixture-not-human", plan_sha256: sha(envelope), runtime_sha256: runtime,
      review_sha256: review.digest, exploratory: review.exploratory, findings: [], history: [] }));
    const events = [];
    const result = await executeStudy(ctx, directory, plan, bundle, new AbortController().signal, async event => events.push(event));
    assert.equal(result.measurements.length, plan.methods.length * bundle.variants.length * bundle.seeds.length);

    for (const variant of bundle.variants) for (const seed of bundle.seeds) {
      const rows = result.measurements.filter(m => m.variant === variant.id && m.seed === seed);
      assert.equal(new Set(rows.map(r => r.initial_sha256)).size, 1);
      assert.ok(rows.every(r => r.initial_sha256 !== r.checkpoint_sha256 && Number.isFinite(r.scores.error)));
    }

    assert.ok(result.comparisons.every(c => c.conclusion === "insufficient_repetitions"));
    assert.equal(result.hardware.cpu_fallback, false);
    assert.equal(result.review_sha256, review.digest);
    assert.equal(events.filter(e => e.kind === "measurement").length, result.measurements.length);
    assert.deepEqual(JSON.parse(await readFile(join(directory, "result.json"), "utf8")), result);
    console.info("GPU software-fixture evidence:", directory, result.hardware.device, result.measurements.length);
  } finally { delete process.env.STUDY_DUMMY_SECRET; await ctx.fiber.dispose(); }
});

// A watchdog for the opt-in test process, not a production planning limit.
const liveTestTimeoutMs = 1500000;

test("fresh OpenUnlearn URL reaches the live DSH extraction boundary", { skip: process.env.STUDY_VERIFY_LIVE !== "1" }, async () => {
  const parent = join(root, ".research/study-verification"); await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(join(parent, "live-"));
  const profile = join(directory, "dsh/profiles/research"); await mkdir(profile, { recursive: true });
  await copyFile("dsh/profiles/research/package.json", join(profile, "package.json"));
  await symlink(resolve("dsh/profiles/research/node_modules"), join(profile, "node_modules"), "dir");
  const patch = await readFile("dsh/profiles/research/cordis.patch.yml", "utf8");
  await writeFile(join(profile, "cordis.patch.yml"), `${patch}\n- id: research-workspace\n  config:\n    workspace: ${JSON.stringify(directory)}\n`);
  const child = spawn("node", ["node_modules/@deepseek-ai/dsh/lib/bin.js", "--profile", "research", "--no-open", "--port", "0"], { cwd: root, env: { ...process.env, DSH_HOME: join(directory, "dsh"), DSH_TELEMETRY_DISABLED: "1", ARCHIFY_UPDATE_CHECK_DISABLED: "1" }, stdio: ["ignore", "pipe", "pipe"] });
  child.stderr.resume(); let startup = "", entry;
  const exit = once(child, "exit");
  const timer = setTimeout(() => child.kill("SIGINT"), liveTestTimeoutMs + 60000);

  try {
    for await (const chunk of child.stdout.iterator({ destroyOnReturn: false })) {
      startup += chunk.toString(); const match = startup.match(/dsh web: (https?:\/\/\S+)/u);

      if (match) { entry = new URL(match[1]); break; }
    }

    child.stdout.resume(); assert.ok(entry, "DSH startup must announce an authenticated entrypoint"); entry.hostname = "127.0.0.1";
    const landing = await fetch(entry, { redirect: "manual" });
    const cookie = landing.headers.get("set-cookie")?.split(";")[0]; assert.ok(cookie);
    const headers = { cookie, "content-type": "application/json" };
    const admitted = await fetch(new URL("/api/experiment/start", entry), { method: "POST", headers, body: JSON.stringify({ paper_url: "https://arxiv.org/html/2406.17216v2" }) });
    const admission = await admitted.json();
    await writeFile(join(directory, "admission.json"), JSON.stringify({ status: admitted.status, body: admission }, null, 2));
    assert.equal(admitted.status, 202, JSON.stringify(admission));
    let state;

    const deadline = Date.now() + liveTestTimeoutMs + 30000;

    while (Date.now() < deadline) {
      const response = await fetch(new URL(`/api/experiment/run?id=${admission.id}`, entry), { headers }); state = await response.json();
      assert.equal(response.status, 200);

      if (["planned", "failed", "cancelled"].includes(state.status)) break;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }

    await writeFile(join(directory, "observed-run.json"), JSON.stringify(state, null, 2), { mode: 0o600 });
    console.info("Live extraction evidence:", directory, "status:", state.status, "methods:", state.study?.methods.map(m => m.name), "error:", state.error);
    assert.equal(state.status, "planned", state.error);
    assert.ok(state.study.methods.length >= 8, "All evaluated methods must be represented, not a fixed pair");
    assert.ok(state.bundle); assert.equal(state.result, undefined);

    if (process.env.STUDY_VERIFY_EXECUTE === "1") {
      clearTimeout(timer);
      assert.equal(state.bundle.budget_seconds, undefined);
      assert.ok(state.review.ready, "Resolve scientific clarifications in the app before approval");

      const approved = await fetch(new URL("/api/experiment/train", entry), { method: "POST", headers,
        body: JSON.stringify({ id: admission.id, revision: state.revision, plan_sha256: state.plan_sha256, review_sha256: state.review.digest }) });

      assert.equal(approved.status, 202, await approved.text());

      for (;;) {
        const response = await fetch(new URL(`/api/experiment/run?id=${admission.id}`, entry), { headers });
        state = await response.json();
        assert.equal(response.status, 200);

        if (["completed", "failed", "cancelled", "repairing", "planned"].includes(state.status)) break;
        await new Promise(resolve => setTimeout(resolve, 1000));
      }

      if (state.status === "repairing") await fetch(new URL("/api/experiment/stop", entry), {
        method: "POST", headers, body: JSON.stringify({ id: admission.id }),
      });
      await writeFile(join(directory, "observed-execution.json"), JSON.stringify(state, null, 2), { mode: 0o600 });
      console.info("Approved live execution evidence:", directory, "status:", state.status, "error:", state.error);
      assert.equal(state.status, "completed", state.error);
      assert.ok(state.result.measurements.length > 0);
      assert.equal(state.result.hardware.cpu_fallback, false);
    }
  } finally { clearTimeout(timer); child.kill("SIGINT"); await exit; }
});
