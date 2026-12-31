//! Fixed execution boundary for generated strategy code and repair verification.
import { createHash } from "node:crypto";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { stripTypeScriptTypes } from "node:module";
import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-subprocess";

import { z } from "zod";
import type { Paper } from "./paper.js";

export const sections = ["overview", "method", "experiments", "hyperparameters"] as const;
export const strategyPath = "plugins/research/src/extraction.ts";
export const modelPath = "training/src/model.rs";
export const digest = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");

export type Mount = { source: string; target: string; writable?: boolean; device?: boolean };

export type Overlay = { lower: string; upper: string; work: string; target: string };

export async function isolated(ctx: Context, directory: string, argv: string[], signal: AbortSignal, options: {
  input?: string; seconds?: number | "gpu"; mounts?: Mount[]; overlay?: Overlay; memory?: number;
  environment?: [string, string][];
  network?: boolean; outputBytes?: number; observe?: (chunk: string) => Promise<void>;
} = {}) {
  if (process.platform !== "linux") throw new Error("Automatic source repair requires the verified Linux isolation boundary.");

  const executable = await ctx.subprocess.resolveExecutable("bwrap", undefined, signal);
  const node = await realpath(process.execPath);
  const seconds = options.seconds ?? 10;
  // GPU work is bounded by its approved workload, not elapsed or process CPU time.
  const deadline = seconds === "gpu" ? signal : AbortSignal.any([signal, AbortSignal.timeout(seconds * 1000)]);

  const args = [executable, "--unshare-all", "--die-with-parent", "--new-session", "--cap-drop", "ALL",
    "--ro-bind", "/usr", "/usr", "--ro-bind", "/lib", "/lib", "--ro-bind", "/lib64", "/lib64",
    "--ro-bind", node, "/runtime/node", "--ro-bind", directory, "/work",
    "--proc", "/proc", "--dev", "/dev", "--size", "67108864", "--tmpfs", "/tmp",
    "--clearenv", "--setenv", "HOME", "/tmp", "--setenv", "PATH", "/usr/bin:/runtime",
    "--setenv", "MESA_SHADER_CACHE_DISABLE", "true", "--setenv", "XDG_RUNTIME_DIR", "/tmp"];

  if (options.network) args.push("--share-net", "--ro-bind", "/etc/resolv.conf", "/etc/resolv.conf");

  for (const mount of options.mounts ?? []) {
    args.push(mount.device ? "--dev-bind" : mount.writable ? "--bind" : "--ro-bind", mount.source, mount.target);
  }

  for (const [name, value] of options.environment ?? []) args.push("--setenv", name, value);

  if (options.overlay) {
    const o = options.overlay;
    args.push("--overlay-src", o.lower, "--overlay", o.upper, o.work, o.target);
  }

  args.push("--chdir", "/work", "--", "/usr/bin/nice", "-n", "19", "/usr/bin/prlimit",
    ...(seconds === "gpu" ? [] : [`--cpu=${seconds}`]), "--fsize=2147483648", "--nofile=256", `--data=${options.memory ?? 1073741824}`,
    "--", ...argv);

  const child = ctx.subprocess.spawn({ argv: args, cwd: directory, signal: deadline, graceMs: 1000,
    stdio: { stdin: options.input === undefined ? "ignore" : { data: options.input },
      stdout: options.observe ? "pipe" : { maxBytes: Math.min(options.outputBytes ?? 262144, 16000000) }, stderr: { maxBytes: 65536 } } });

  const done = child.done.then(value => ({ ok: true as const, value }), error => ({ ok: false as const, error }));

  try {
    if (options.observe) {
      if (!child.stdout) throw new Error("Sandbox stream is unavailable.");
      let bytes = 0;

      for await (const chunk of child.stdout) {
        bytes += Buffer.byteLength(chunk);

        if (bytes > 16_000_000) throw new Error("Sandbox event output exceeded its limit.");
        await options.observe(chunk.toString());
      }
    }

    const outcome = await done;

    if (!outcome.ok) throw outcome.error;
    deadline.throwIfAborted();
    const stdout = child.collected.stdout?.readFrom(0);
    const stderr = child.collected.stderr?.readFrom(0);

    if ((!options.observe && (!stdout || stdout.lossy)) || !stderr || stderr.lossy) throw new Error("Sandbox output exceeded its bounded capture.");

    if (outcome.value.exitCode !== 0) throw new Error(`Sandbox command failed (${outcome.value.exitCode ?? outcome.value.signal}): ${(stderr.text + (stdout?.text ?? "")).slice(-12000)}`);

    return stdout?.text ?? "";
  } finally {
    child.terminate();

    if (!await child.waitForExit(AbortSignal.timeout(5000))) throw new Error("Sandbox descendants did not stop; recovery cannot continue.");
  }
}

const strategyResult = z.object({ ids: z.array(z.string().min(1)).min(1).max(35),
  instructions: z.string().min(1).max(8000), maxTokens: z.literal(16000) }).strict();

export async function capsule(workspace: string, source: string, worker: string) {
  if (Buffer.byteLength(source) > 65536) throw new Error("Repairable source exceeds 64 KiB.");

  const compiled = stripTypeScriptTypes(source);

  const id = digest(source + worker);
  const directory = join(workspace, ".research", "code", id);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(join(directory, "extraction.js"), compiled, { mode: 0o600 });
  await writeFile(join(directory, "policy-worker.js"), worker, { mode: 0o600 });
  await writeFile(join(directory, "package.json"), '{"type":"module"}\n', { mode: 0o600 });

  return directory;
}

export async function strategy(ctx: Context, directory: string, paper: Paper, section: typeof sections[number], signal: AbortSignal) {
  const raw = await isolated(ctx, directory, ["/runtime/node", "--max-old-space-size=64", "/work/policy-worker.js"], signal,
    { input: JSON.stringify({ section, blocks: paper.blocks }) });

  const result = strategyResult.parse(JSON.parse(raw));
  const known = new Map(paper.blocks.map(b => [b.id, b]));

  if (new Set(result.ids).size !== result.ids.length || result.ids.some(id => !known.has(id))) throw new Error("Extraction strategy returned fabricated or duplicate source IDs.");

  const blocks = result.ids.map(id => {
    const block = known.get(id);

    if (!block) throw new Error("Unknown source ID.");

    return block;
  });

  const expected = { overview: /DoRA/iu, method: /decompos|magnitude/iu,
    experiments: /commonsense/iu, hyperparameters: /Table 8:/iu }[section];

  if (!blocks.some(b => expected.test(b.text))) throw new Error(`Extraction strategy omitted required source material for ${section}.`);

  return { ...result, blocks };
}

export async function currentCapsule(workspace: string, worker: string) {
  return capsule(workspace, await readFile(join(workspace, strategyPath), "utf8"), worker);
}
