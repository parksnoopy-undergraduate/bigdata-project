//! Immutable repair checks. Candidate code cannot change these checks or inputs.
import { copyFile, lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Context } from "@deepseek-ai/cordis";
import { z } from "zod";
import { capsule, digest, isolated, modelPath, sections, strategy, strategyPath, type Mount } from "./isolated.js";
import type { Paper } from "./paper.js";

export const protectedSources = ["Cargo.toml", "Cargo.lock", "training/Cargo.toml", "training/src/main.rs",
  "training/src/assets.rs", "ui/Cargo.toml", "ui/src/main.rs", "shell/Cargo.toml", "shell/src/main.rs",
  "plugins/research/src/paper.ts", "plugins/research/src/policy-worker.ts", "plugins/research/src/experiment.ts",
  "plugins/research/src/app.ts", "plugins/research/src/repair.ts", "plugins/research/src/repair-verification.ts",
  "plugins/research/src/notation.ts", "plugins/research/src/isolated.ts", "plugins/research/cordis.patch.yml", "dsh/profiles/research/cordis.patch.yml"];

export const snapshotSources = [...protectedSources, modelPath, strategyPath];

export async function readRegular(path: string, maximum = 1048576) {
  const stat = await lstat(path);

  if (!stat.isFile() || stat.size > maximum || await realpath(path) !== path) throw new Error("Verification artifact is not a bounded regular file.");

  return readFile(path);
}

export async function hashRegular(path: string) {
  const stat = await lstat(path);

  if (!stat.isFile() || stat.size > 2147483648 || await realpath(path) !== path) throw new Error("Runtime is not a bounded regular file.");
  const hash = createHash("sha256");

  for await (const chunk of createReadStream(path)) hash.update(chunk);
  const after = await lstat(path);

  if (stat.ino !== after.ino || stat.size !== after.size || stat.mtimeMs !== after.mtimeMs) throw new Error("Runtime changed while hashing.");

  return hash.digest("hex");
}

export async function sourceCut(workspace: string, files: string[]) {
  const values: [string, string][] = [];

  for (const file of files) {
    const path = join(workspace, file);

    if (!(await lstat(path)).isFile() || await realpath(path) !== path) throw new Error(`Source is not a regular workspace file: ${file}`);
    values.push([file, digest(await readFile(path))]);
  }

  return digest(JSON.stringify(values));
}

export async function snapshot(workspace: string, directory: string) {
  for (const file of snapshotSources) {
    const target = join(directory, file);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await copyFile(join(workspace, file), target);
  }

  await writeFile(join(directory, "package.json"), '{"type":"module"}\n', { mode: 0o600 });
}

export async function verifyStrategy(ctx: Context, workspace: string, directory: string, paper: Paper, worker: string, signal: AbortSignal) {
  const code = await capsule(workspace, await readFile(join(directory, strategyPath), "utf8"), worker);
  await mkdir(join(directory, "node_modules"), { recursive: true, mode: 0o700 });
  await mkdir(join(directory, "plugins/research/node_modules"), { recursive: true, mode: 0o700 });
  await isolated(ctx, directory, ["/runtime/node", "/work/node_modules/typescript/bin/tsc", "--noEmit", "--strict",
    "--skipLibCheck", "--target", "ES2024", "--module", "NodeNext", "--types", "node", `/work/${strategyPath}`], signal,
    { seconds: 30, mounts: [{ source: fileURLToPath(new URL("../../../node_modules", import.meta.url)), target: "/work/node_modules" },
      { source: fileURLToPath(new URL("../node_modules", import.meta.url)), target: "/work/plugins/research/node_modules" }] });

  for (const section of sections) await strategy(ctx, code, paper, section, signal);

  return { kind: "strategy" as const, sections: [...sections], source_sha256: digest(await readFile(join(directory, strategyPath))) };
}

const method = z.object({ method: z.enum(["lora", "dora"]), steps: z.literal(1), checkpoint_reloaded: z.literal(true),
  checkpoint_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  adapter_b_squared_norm: z.number().positive(), before: z.record(z.string(), z.object({ cases: z.literal(1), mean_causal_nll: z.number().finite() })),
  after: z.record(z.string(), z.object({ cases: z.literal(1), mean_causal_nll: z.number().finite() })) }).passthrough();

const smoke = z.object({ kind: z.literal("completed"), verification: z.literal(true), paired_steps: z.literal(1),
  gpu: z.object({ backend: z.literal("vulkan"), cpu_fallback: z.literal(false) }).passthrough(), methods: z.tuple([method, method]) }).passthrough();

async function rustToolchain(ctx: Context, workspace: string, signal: AbortSignal) {
  const rustup = await ctx.subprocess.resolveExecutable("rustup", undefined, signal);

  const child = ctx.subprocess.spawn({ argv: [rustup, "which", "rustc"], cwd: workspace, signal,
    stdio: { stdin: "ignore", stdout: { maxBytes: 4096 }, stderr: { maxBytes: 4096 } }, graceMs: 1000 });

  try {
    const result = await child.done;
    const output = child.collected.stdout?.readFrom(0);

    if (result.exitCode !== 0 || !output || output.lossy) throw new Error("Cannot locate the installed Rust toolchain for offline verification.");

    return dirname(dirname(output.text.trim()));
  } finally {
    child.terminate();

    if (!await child.waitForExit(AbortSignal.timeout(5000))) throw new Error("Rust toolchain lookup did not stop.");
  }
}

export async function verifyModel(ctx: Context, workspace: string, directory: string, plan: Uint8Array, signal: AbortSignal) {
  const toolchain = await rustToolchain(ctx, workspace, signal);
  const cargoHome = process.env.CARGO_HOME ?? join(homedir(), ".cargo");
  const privateCargo = join(directory, "cargo-home");
  const upper = join(directory, "target-upper");
  const work = join(directory, "target-work");

  for (const path of [privateCargo, upper, work, join(directory, "target"), join(directory, "results")]) await mkdir(path, { recursive: true, mode: 0o700 });

  await isolated(ctx, directory, [join(toolchain, "bin", "cargo"), "build", "--offline", "--locked", "--jobs", "2",
    "--manifest-path", join(workspace, "Cargo.toml"), "--target-dir", join(workspace, "target"), "-p", "adapter-training"], signal, {
    seconds: 300, memory: 8589934592,
    environment: [["CARGO_HOME", cargoHome], ["RUSTC", join(toolchain, "bin", "rustc")]],
    mounts: [{ source: directory, target: workspace }, { source: toolchain, target: toolchain },
      {source:"/etc/alternatives",target:"/etc/alternatives"},
      { source: privateCargo, target: cargoHome, writable: true }, { source: join(cargoHome, "registry"), target: join(cargoHome, "registry") }],
    overlay: { lower: fileURLToPath(new URL("../../../target", import.meta.url)), upper, work, target: join(workspace, "target") },
  });
  const binary = join(upper, "debug", "adapter-training");

  if (!(await lstat(binary)).isFile()) throw new Error("Candidate build did not produce an independent worker.");

  const results = join(directory, "gpu-verification");
  await mkdir(results, { recursive: true, mode: 0o700 });
  await mkdir(join(workspace,".research","experiments","cache"),{recursive:true,mode:0o700});
  const name = randomUUID();
  const run = join(results, name);
  await mkdir(run, { mode: 0o700 });
  await mkdir(join(results, "cache"), { recursive: true, mode: 0o700 });
  {
    await writeFile(join(run, "plan.json"), plan, { mode: 0o600 });

    const mounts: Mount[] = [{ source: results, target: "/work/results", writable: true },
      { source: join(workspace, ".research", "experiments", "cache"), target: "/work/results/cache" },
      { source: binary, target: "/runtime/training" }, { source: "/dev/dri", target: "/dev/dri", device: true },
      { source: "/sys", target: "/sys" }];

    await isolated(ctx, directory, ["/runtime/training", "--prepare-verification", `/work/results/${name}`], signal,
      { seconds: 300, network: true, mounts: [{source:results,target:"/work/results",writable:true},
        {source:binary,target:"/runtime/training"},
        {source:join(workspace,".research","experiments","cache"),target:"/work/results/cache",writable:true}] });
    await isolated(ctx, directory, ["/runtime/training", "--verify-training", `/work/results/${name}`], signal,
      { seconds: "gpu", memory: 8589934592, mounts });
    const result = smoke.parse(JSON.parse((await readRegular(join(run, "result.json"))).toString("utf8")));

    if (result.methods[0].method !== "lora" || result.methods[1].method !== "dora") throw new Error("Candidate did not measure both methods in order.");

    for (const m of result.methods) {
      if (Object.keys(m.before).join() !== "boolq" || Object.keys(m.after).join() !== "boolq") throw new Error("Candidate changed the fixed smoke evaluator.");

      if (digest(await readRegular(join(run, `${m.method}.burnpack`), 536870912)) !== m.checkpoint_sha256) throw new Error("Candidate checkpoint digest mismatch.");
    }

    if (Math.abs(result.methods[0].before.boolq.mean_causal_nll - result.methods[1].before.boolq.mean_causal_nll) > 0.00001) throw new Error("Methods no longer start from the same measured baseline.");

  return { kind: "model" as const, source_sha256: digest(await readFile(join(directory, modelPath))),
      binary, binary_sha256: await hashRegular(binary), candidate: result };
  }
}
