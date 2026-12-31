//! Host-owned approval, GPU isolation, independent scoring and paired analysis.
import { copyFile, lstat, mkdir, readFile, readdir, readlink, realpath, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Context } from "@deepseek-ai/cordis";
import { z } from "zod";
import { isolated, type Mount } from "./isolated.js";
import { publicBytes, sha, type Bundle, type StudyPlan } from "./study-paper.js";

const project = fileURLToPath(new URL("../../../", import.meta.url));
const worker = join(project, "plugins/research/src/study-runtime.py");
const point = z.object({ case_id: z.string().min(1).max(160), value: z.number().finite() }).strict();
const populations = z.record(z.string(), z.array(point).min(1).max(1000000));

type Population = z.infer<typeof populations>;

export const eventSchema = z.object({ kind: z.string() }).catchall(z.json());

export type StudyEvent = z.infer<typeof eventSchema>;

type PhaseRequest = { config: Bundle["config"]; variant: Bundle["variants"][number]; seed: number; method?: string };

export const runtimeContract = `The host uses Python/PyTorch on a physical CUDA or XPU GPU, never CPU fallback. No shell or network is available to generated code. Available packages: torch, torchvision, numpy, safetensors and Python standard library. No pip or subprocess setup.
Submit complete Python modules, not placeholders. protocol.py must define:
prepare(config, assets, output_directory) -> {"inputs": JSON, "references": {metric_id: [{"case_id": str, "value": finite_number}]}}. This runs without GPU access. assets maps approved asset IDs to local read-only paths. Decode/prepare data here, writing feature/training files ONLY under output_directory. Never write evaluation labels or references there. Return references separately. inputs must be JSON and may refer to files under /data. Evaluation case IDs must match references exactly.
build_model(config, inputs, device) -> torch.nn.Module on device (architecture only).
initialise(config, inputs, device) -> initial trained/pretrained model on device; same architecture as build_model. Perform original training here or load approved weights. The host creates ONE checkpoint per seed/variant and independently clones it for every method.
predict(model, inputs, config, device) -> {metric_id: [{"case_id": str, "value": finite_number}]}. This is the independent, reviewable measurement implementation; it cannot import methods. It runs in a separate process AFTER checkpoint save/reload with method code and evaluation references absent. Compute predictions/statistics, never aggregate benchmark scores.
methods.py must define run(model, request, device) -> model or None. Mutate only the supplied model. The worker passes a flat dictionary, NOT request['config']. Read shared config keys directly from request. The host supplies request['method'] (ID), request['inputs'], request['seed'], request['variant'] (object with id, kind and parameters) and request['method_parameters'] (method_config[current_method_id] or {}). Never put these five keys in config. Key method_config only by study method IDs. Read variant settings from request['variant']['parameters']; they are not merged automatically.
Use /data for read-only prepared data; do not read /assets or references. All floating-point torch computation must use the supplied GPU device. CPU tensor kernels fail. Input preparation and final serialization may use CPU; never implement CPU training or a fallback.
The host calls every extracted method for every variant and seed, with the same immutable inputs and initial checkpoint. Variants include paper_protocol and stricter_controls. Preserve method-defining treatments; do not equalize learning rates just for convenience. Any deviation from the paper must be explicit. The fixed scorer supports accuracy (predicted class vs class label), mean_squared_error (predicted scalar vs target), tpr_at_fpr (score vs membership label, FPR<=0.01). Use separate metric IDs for separate evaluation populations.
No scientific scores may be submitted by the model. Equivalence margins must be proposed with rationale BEFORE measurements. A paired bootstrap interval is exploratory and never establishes equivalence with fewer than five seeds. Full execution requires authenticated human approval of exact sources, assets, settings, evaluator and budget. Missing assets, data, unsupported kernels or unresolved method definitions must be reported, not replaced by fake data or trivial functions.`;

export async function executionIdentity() {
  const files = ["plugins/research/src/study.ts", "plugins/research/src/study-runtime.py", "plugins/research/src/study-runtime.ts", "plugins/research/src/study-paper.ts", "plugins/research/src/notation.ts", "plugins/research/src/isolated.ts", "pyproject.toml", "uv.lock"];
  const pairs = [];
  files.push("plugins/research/src/verification.ts", "plugins/research/src/review.ts", "plugins/research/src/comparison-review.ts", "plugins/research/src/study-team.ts");

  for (const file of files) pairs.push([file, sha(await readFile(join(project, file)))]);
  const libraries = join(project, ".research/gpu-runtime/root");

  const names = await readdir(libraries, { recursive: true }).catch((error): string[] => {
    if (error.code !== "ENOENT") throw error;

    return [];
  });

  for (const name of names.filter(name => /\.so(?:\.|$)/.test(name)).sort()) {
    const path = await realpath(join(libraries, name));

    if (!path.startsWith(`${libraries}/`)) throw new Error("GPU library escapes its project-local installation.");
    pairs.push([name, sha(await readFile(path))]);
  }

  return sha(JSON.stringify(pairs));
}

async function bytes(path: string, maximum = 32_000_000) {
  const s = await lstat(path);

  if (!s.isFile() || s.size > maximum || await realpath(path) !== path) throw new Error("Non-regular or oversized execution artifact.");

  return readFile(path);
}

async function pythonMounts(): Promise<{ executable: string; mounts: Mount[]; environment: [string, string][] }> {
  const executable = join(project, ".venv/bin/python");
  const installation = dirname(dirname(await realpath(executable)));

  const link = await readlink(executable).catch(error => {
    if (error.code !== "EINVAL") throw error;

    return executable;
  });

  const alias = dirname(dirname(resolve(dirname(executable), link)));
  const libraries = join(project, ".research/gpu-runtime/root");

  const local = await lstat(libraries).catch(error => {
    if (error.code !== "ENOENT") throw error;

    return null;
  });

  if (local && (!local.isDirectory() || await realpath(libraries) !== libraries)) throw new Error("GPU runtime must be a regular project-local directory.");
  const environment: [string, string][] = [["TORCHINDUCTOR_CACHE_DIR", "/tmp/torch"], ["TRITON_CACHE_DIR", "/tmp/triton"]];

  if (local) environment.push(["LD_LIBRARY_PATH", `${libraries}/usr/lib/x86_64-linux-gnu:${libraries}/usr/local/lib`]);

  return { executable, mounts: [{ source: join(project, ".venv"), target: join(project, ".venv") },
    { source: installation, target: installation }, { source: worker, target: "/runtime/study.py" },
    ...(alias !== installation ? [{ source: installation, target: alias }] : []),
    ...(local ? [{ source: libraries, target: libraries }] : [])],
    environment };
}

async function gpuMounts(): Promise<Mount[]> {
  const names = (await readdir("/dev")).filter(name => name === "dri" || /^nvidia(?:[0-9]+|ctl|-uvm(?:-tools)?|-caps)$/.test(name));

  return [{ source: "/sys", target: "/sys" }, ...names.map(name => ({ source: `/dev/${name}`, target: `/dev/${name}`, device: true }))];
}

export async function syntaxBundle(ctx: Context, directory: string, bundle: Bundle, signal: AbortSignal) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(join(directory, "protocol.py"), bundle.protocol, { mode: 0o600 });
  await writeFile(join(directory, "methods.py"), bundle.methods, { mode: 0o600 });
  const python = await pythonMounts();
  await isolated(ctx, directory, [python.executable, "-I", "/runtime/study.py", "syntax"], signal,
    { environment: python.environment, mounts: [...python.mounts, { source: directory, target: "/bundle" }] });
}

export async function collectAssets(directory: string, assets: Bundle["assets"], cache: string,
  signal: AbortSignal, event: (value: StudyEvent) => Promise<void>) {
  const target = join(directory, "assets");
  await mkdir(target, { recursive: true, mode: 0o700 });
  let total = 0;

  for (const asset of assets) {
    signal.throwIfAborted();

    const content = await bytes(join(cache, asset.sha256), 256000000).catch(async error => {
      if (error.code !== "ENOENT") throw error;

      return (await publicBytes(asset.url, signal, 256000000)).bytes;
    });

    if (sha(content) !== asset.sha256) throw new Error(`Proposed asset digest mismatch: ${asset.id}`);
    total += content.length;

    if (total > 512000000) throw new Error("Prepared asset byte budget exhausted.");
    await writeFile(join(target, asset.id), content, { mode: 0o600 });
    await event({ kind: "asset_collected", asset: asset.id, sha256: asset.sha256, bytes: content.length });
  }
}

export function score(raw: Population, references: Population, metrics: Bundle["metrics"]) {
  const result: Record<string, number> = {};

  if (Object.keys(raw).sort().join() !== metrics.map(m => m.id).sort().join()
    || Object.keys(references).sort().join() !== metrics.map(m => m.id).sort().join()) throw new Error("Metric populations do not match the approved evaluator.");

  for (const metric of metrics) {
    const expected = references[metric.id]; const observed = raw[metric.id];
    const known = new Map(expected.map(p => [p.case_id, p.value]));

    if (known.size !== expected.length || new Set(observed.map(p => p.case_id)).size !== observed.length
      || expected.length !== observed.length || observed.some(p => !known.has(p.case_id))) throw new Error("Evaluation population mismatch.");

    if (metric.kind === "accuracy") {
      if (expected.some(p => !Number.isInteger(p.value)) || observed.some(p => !Number.isInteger(p.value))) throw new Error("Classification outputs must be class IDs.");
      result[metric.id] = observed.filter(p => p.value === known.get(p.case_id)).length / expected.length;
    } else if (metric.kind === "mean_squared_error") {
      result[metric.id] = observed.reduce((sum, p) => sum + (p.value - known.get(p.case_id)!) ** 2, 0) / expected.length;
    } else {
      if (expected.some(p => p.value !== 0 && p.value !== 1)) throw new Error("ROC references must be membership labels.");
      const negatives = expected.filter(p => p.value === 0).length, positives = expected.length - negatives;

      if (negatives < 100 || positives < 1) throw new Error("Insufficient membership evaluation population for FPR 0.01.");
      let fp = 0, tp = 0, best = 0;
      const ranked = [...observed].sort((a, b) => b.value - a.value);

      for (let i = 0; i < ranked.length;) {
        const threshold = ranked[i].value;

        while (i < ranked.length && ranked[i].value === threshold) {
          if (known.get(ranked[i++].case_id) === 0) fp++; else tp++;
        }

        if (fp / negatives <= 0.01) best = Math.max(best, tp / positives);
      }

      result[metric.id] = best;
    }

    if (!Number.isFinite(result[metric.id])) throw new Error("Non-finite measured score.");
  }

  return result;
}

export type Measurement = { method: string; variant: string; seed: number; scores: Record<string, number>; initial_sha256: string; checkpoint_sha256: string };

type VariantComparison = { kind: "variant"; method: string; original: string; controlled: string; metric: string;
  paired_differences: number[]; mean_difference: number; bootstrap_95: number[]; margin: number; conclusion: string };

type MethodComparison = { kind: "method"; method: string; reference: string; variant: string; metric: string;
  paired_differences: number[]; mean_difference: number; bootstrap_95: number[]; margin: number; conclusion: string };

export function analyse(measurements: Measurement[], plan: StudyPlan, bundle: Bundle) {
  return analyseResults(measurements, plan, bundle).comparisons;
}

export function analyseResults(measurements: Measurement[], plan: StudyPlan, bundle: Bundle) {
  const comparisons: (VariantComparison | MethodComparison)[] = [];

  const sensitivity: { method: string; metric: string; variant: string; controlled: string;
    paper_delta: number; strict_delta: number; reversed: boolean }[] = [];

  const grid = new Map<string, Measurement>();

  for (const row of measurements) {
    const key = `${row.variant}:${row.method}:${row.seed}`;

    if (grid.has(key)) throw new Error("Duplicate paired measurement.");
    grid.set(key, row);
  }

  function value(variant: string, method: string, seed: number, metric: string) {
    const score = grid.get(`${variant}:${method}:${seed}`)?.scores[metric];

    if (score === undefined || !Number.isFinite(score)) throw new Error("Incomplete paired comparison.");

    return score;
  }

  const average = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
  const controls = bundle.variants.filter(v => v.kind === "stricter_controls");

  function compare(differences: number[]) {
    const mean = average(differences);
    let state = 146959810;

    const bootstrap = Array.from({ length: 10000 }, () => {
      let total = 0;

      for (let i = 0; i < differences.length; i++) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        // Use the high bits: an LCG's low bits cycle with a period that divides any
        // power-of-two index count, which would make every resample identical.
        total += differences[Math.floor((state / 4294967296) * differences.length)];
      }

      return total / differences.length;
    }).sort((a, b) => a - b);

    return { mean, interval: [bootstrap[249], bootstrap[9749]] };
  }

  for (const original of bundle.variants.filter(v => v.kind === "paper_protocol")) {
    for (const controlled of controls) for (const method of plan.methods) for (const metric of bundle.metrics) {
      const differences = bundle.seeds.map(seed => value(controlled.id, method.id, seed, metric.id) - value(original.id, method.id, seed, metric.id));

      const { mean, interval } = compare(differences);
      comparisons.push({ kind: "variant", method: method.id, original: original.id, controlled: controlled.id, metric: metric.id,
        paired_differences: differences, mean_difference: mean, bootstrap_95: interval, margin: metric.margin,
        conclusion: bundle.seeds.length < 5 ? "insufficient_repetitions" : interval[0] > -metric.margin && interval[1] < metric.margin ? "exploratory_equivalence" : "equivalence_not_established" });
    }
  }

  const reference = bundle.reference && plan.methods.some(m => m.id === bundle.reference) ? bundle.reference : plan.methods[0].id;

  for (const variant of bundle.variants.filter(v => v.kind === "paper_protocol")) for (const metric of bundle.metrics) {
    for (const method of plan.methods.filter(m => m.id !== reference)) {
      const deltas = (id: string) => bundle.seeds.map(seed => value(id, method.id, seed, metric.id) - value(id, reference, seed, metric.id));
      const differences = deltas(variant.id);
      const { mean, interval } = compare(differences);

      for (const controlled of controls) {
        const strict = average(deltas(controlled.id));
        // Descriptive sign change only; ignore numerical noise even for a zero margin.
        const tolerance = 1e-12;
        sensitivity.push({ method: method.id, metric: metric.id, variant: variant.id, controlled: controlled.id,
          paper_delta: mean, strict_delta: strict,
          reversed: (mean > tolerance && strict < -tolerance) || (mean < -tolerance && strict > tolerance) });
      }

      // Accuracy rewards larger values; error-like metrics reward smaller ones.
      const higher = metric.kind === "accuracy";

      const favours = interval[0] > metric.margin ? higher ? "method" : "reference"
        : interval[1] < -metric.margin ? higher ? "reference" : "method" : "indeterminate";

      comparisons.push({ kind: "method", method: method.id, reference, variant: variant.id, metric: metric.id,
        paired_differences: differences, mean_difference: mean, bootstrap_95: interval, margin: metric.margin,
        conclusion: bundle.seeds.length < 5 ? "insufficient_repetitions" : favours });
    }
  }

  return { comparisons, sensitivity };
}

export async function executeStudy(ctx: Context, directory: string, plan: StudyPlan, bundle: Bundle,
  signal: AbortSignal, event: (value: StudyEvent) => Promise<void>) {
  const envelope = await bytes(join(directory, "plan.json"));
  const approval = JSON.parse((await bytes(join(directory, "approval.json"))).toString());

  if (approval.plan_sha256 !== sha(envelope) || approval.runtime_sha256 !== await executionIdentity()) throw new Error("Approval is stale; no execution is permitted.");
  const stored = JSON.parse(envelope.toString());

  if (sha(JSON.stringify(stored.study)) !== sha(JSON.stringify(plan)) || sha(JSON.stringify(stored.bundle)) !== sha(JSON.stringify(bundle))) throw new Error("Execution does not match the approved plan.");

  if (bundle.reference && !plan.methods.some(m => m.id === bundle.reference)) throw new Error("The reference method is not part of the plan.");

  for (const id of Object.keys(bundle.method_config ?? {})) if (!plan.methods.some(m => m.id === id)) throw new Error(`Method settings refer to an unknown method: ${id}`);

  for (const [name, source] of [["protocol", bundle.protocol], ["methods", bundle.methods]]) {
    if (sha(await bytes(join(directory, "bundle", `${name}.py`))) !== sha(source)) throw new Error("Generated code changed after approval.");
  }

  const python = await pythonMounts();
  const devices = await gpuMounts();
  const working = join(directory, "execution");
  await mkdir(working, { mode: 0o700 });
  const boundary = join(working, "boundary");
  await mkdir(boundary, { mode: 0o700 });
  const data = join(working, "data"), assets = join(working, "assets"), evaluator = join(working, "evaluator");

  for (const p of [data, assets, evaluator]) await mkdir(p, { mode: 0o700 });
  await writeFile(join(evaluator, "protocol.py"), bundle.protocol, { mode: 0o600 });

  const hardware = JSON.parse(await isolated(ctx, boundary, [python.executable, "-I", "/runtime/study.py", "hardware"], signal,
    { seconds: 60, memory: 17179869184, environment: python.environment, mounts: [...python.mounts, ...devices] }));

  await event({ kind: "hardware", ...hardware });
  const assetPaths: Record<string, string> = {};

  for (const asset of bundle.assets) {
    const content = await bytes(join(directory, "assets", asset.id), 256000000);

    if (sha(content) !== asset.sha256) throw new Error(`Approved asset digest mismatch: ${asset.id}`);
    await writeFile(join(assets, asset.id), content, { mode: 0o600, flag: "wx" });
    assetPaths[asset.id] = `/assets/${asset.id}`;
  }

  const prepared = JSON.parse(await isolated(ctx, boundary, [python.executable, "-I", "/runtime/study.py", "prepare"], signal,
    { seconds: 600, memory: 17179869184, environment: python.environment, outputBytes: 16000000, input: JSON.stringify({ config: bundle.config, assets: assetPaths }),
      mounts: [...python.mounts, { source: evaluator, target: "/bundle" }, { source: assets, target: "/assets" }, { source: data, target: "/data", writable: true }] }));

  const references = populations.parse(prepared.references);
  await writeFile(join(working, "references.json"), JSON.stringify(references), { mode: 0o600 });
  const inputDigest = sha(await bytes(join(data, "inputs.json")));
  const measurements: Measurement[] = [];

  const receipt = z.object({ device: z.enum(["xpu", "cuda"]), cpu_fallback: z.literal(false),
    checkpoint_sha256: z.string().regex(/^[a-f0-9]{64}$/), initial_sha256: z.string().nullable().optional(), checkpoint_reloaded: z.literal(true).optional() }).strict();

  async function phase(name: string, request: PhaseRequest, output: string, checkpoint?: string) {
    await mkdir(output, { mode: 0o700 });

    return receipt.parse(JSON.parse(await isolated(ctx, boundary, [python.executable, "-I", "/runtime/study.py", name], signal,
      { seconds: "gpu", memory: 17179869184, environment: python.environment, input: JSON.stringify(request), mounts: [...python.mounts,
        { source: name === "method" ? join(directory, "bundle") : evaluator, target: "/bundle" },
        { source: data, target: "/data" }, { source: output, target: "/output", writable: true },
        ...devices,
        ...(checkpoint ? [{ source: checkpoint, target: "/checkpoint" }] : [])] })));
  }

  for (const variant of bundle.variants) for (const seed of bundle.seeds) {
    const request = { config: bundle.config, variant, seed };
    const initial = join(working, `${variant.id}-${seed}-initial`);
    const base = await phase("initial", request, initial);

    if (sha(await bytes(join(initial, "model.safetensors"), 2_000_000_000)) !== base.checkpoint_sha256) throw new Error("Initial checkpoint integrity mismatch.");

    for (const method of plan.methods) {
      const output = join(working, `${variant.id}-${seed}-${method.id}`);
      await event({ kind: "method_start", method: method.id, variant: variant.id, seed });
      const config = { ...bundle.config, method_parameters: bundle.method_config?.[method.id] ?? {} };
      const trained = await phase("method", { ...request, config, method: method.id }, output, initial);

      if (trained.initial_sha256 !== base.checkpoint_sha256 || sha(await bytes(join(output, "model.safetensors"), 2_000_000_000)) !== trained.checkpoint_sha256) throw new Error("Method changed the initial checkpoint or returned a mismatched artifact.");
      const evaluation = join(working, `${variant.id}-${seed}-${method.id}-evaluation`);
      const evaluated = await phase("evaluate", request, evaluation, output);

      if (!evaluated.checkpoint_reloaded || evaluated.checkpoint_sha256 !== trained.checkpoint_sha256) throw new Error("Independent checkpoint replay mismatch.");
      const raw = populations.parse(JSON.parse((await bytes(join(evaluation, "raw.json"))).toString()));
      const scores = score(raw, references, bundle.metrics);
      const measured = { method: method.id, variant: variant.id, seed, scores, initial_sha256: base.checkpoint_sha256, checkpoint_sha256: trained.checkpoint_sha256 };
      measurements.push(measured);
      await event({ kind: "measurement", ...measured });
    }
  }

  const expected = plan.methods.length * bundle.variants.length * bundle.seeds.length;

  if (measurements.length !== expected) throw new Error("Incomplete experiment grid; no completed comparison may be published.");

  const result = { kind: "completed", fidelity: approval.exploratory ? "adapted_experiment" : bundle.fidelity,
    review_sha256: approval.review_sha256, exploratory: approval.exploratory === true, hardware, input_sha256: inputDigest,
    references_sha256: sha(JSON.stringify(references)), runtime_sha256: approval.runtime_sha256,
    measurements, ...analyseResults(measurements, plan, bundle), limitations: approval.exploratory
      ? [...bundle.limitations, "Exploratory only. Disputed claims are excluded; proposed settings are not paper-reported facts."] : bundle.limitations,
    scope: "Measured execution of an approved protocol; extraction and scientific fidelity require separate review." };

  await writeFile(join(directory, "result.json"), JSON.stringify(result, null, 2), { mode: 0o600, flag: "wx" });
  await copyFile(join(directory, "plan.json"), join(working, "approved-plan.json"));

  return result;
}
