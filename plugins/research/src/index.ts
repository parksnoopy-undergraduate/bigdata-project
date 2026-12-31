import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Context } from "@deepseek-ai/cordis";
import type { SessionEvent } from "@deepseek-ai/dsh-session";
import { pluginRecordOf } from "@deepseek-ai/dsh-session-store";
import type {} from "@deepseek-ai/dsh-subprocess";
import { defineTool } from "@deepseek-ai/dsh-tools";
import { snapshotJsonValue, type JsonValue } from "@deepseek-ai/dsh-util-values";
import { taskSchema } from "./contracts.js";
import { workspaceTool } from "./workflow.js";

export const name = "research-comparison";
export const inject = ["tools", "subprocess"];

export const root = resolve(fileURLToPath(new URL("../../../", import.meta.url)));
const profileRequire = createRequire(join(root, "dsh/profiles/research/package.json"));

export function taskOf(events: readonly SessionEvent[]) {
  for (const event of events) {
    const record = pluginRecordOf(event);

    if (record?.type === "plugin:research-comparison/task") return taskSchema.parse(record.data);
  }
}

async function run(ctx: Context, program: string, args: string[], signal: AbortSignal, timeoutMs: number) {
  signal.throwIfAborted();
  const executable = await ctx.subprocess.resolveExecutable(program);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);

  const child = ctx.subprocess.spawn({
    argv: [executable, ...args],
    cwd: root,
    stdio: { stdin: "ignore", stdout: { maxBytes: 1_048_576 }, stderr: { maxBytes: 65_536 } },
    graceMs: 1000,
    signal: deadline,
    env: { ARCHIFY_UPDATE_CHECK_DISABLED: "1" },
  });

  let result: JsonValue | undefined;
  let stopped = false;

  try {
    const outcome = await child.done;
    const output = child.collected.stdout?.readFrom(0);
    deadline.throwIfAborted();

    if (outcome.exitCode !== 0 || !output || output.lossy) {
      throw new Error("Research operation failed or exceeded its output limit; no successful result was recorded.");
    }

    result = snapshotJsonValue<JsonValue>(JSON.parse(output.text));

    if (result === undefined) {
      throw new Error("Research operation returned a non-JSON result.");
    }
  } finally {
    child.terminate();
    stopped = await child.waitForExit(AbortSignal.timeout(5000));
  }

  if (!stopped) {
    throw new Error("Research subprocess cleanup did not complete.");
  }

  return result;
}

export function comparisonTool(ctx: Context) {
  return defineTool({
    name: "research_compare_fixture",
    description: "Run a bundled trusted engineering comparison and independently score its case outputs. This is not a paper reproduction. No supplied or generated code is accepted. Save the actual JSON result and an unexecuted Notebook containing its observed snapshot.",
    parameters: {
      profile: { type: "string", enum: ["numeric.sort/v1", "text.unique_tokens/v1"], required: true },
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        properties: {
          run_id: { type: "string", required: true },
          result_path: { type: "string", required: true },
          notebook_path: { type: "string", required: true },
          runtime_file: { type: "string", required: true },
          runtime_sha256: { type: "string", required: true },
          observed: { type: "json", required: true },
        },
      },
      render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      const events = exec.agent?.session.snapshotEvents() ?? [];
      const task = taskOf(events);

      if (task && (task.profile !== args.profile || events.filter(event => event.type === "tool/call" && event.data.name === "research_compare_fixture").length > 1)) {
        throw new Error("Only one comparison of the selected task profile is permitted in this workflow.");
      }

      const wheels = (await readdir(join(root, "runtime"))).filter(file => file.endsWith(".whl"));

      if (wheels.length !== 1) throw new Error("Build exactly one comparison runtime before running a fixture.");

      const runtimeFile = wheels[0];
      const runtime = await readFile(join(root, "runtime", runtimeFile));
      const runtimeHash = createHash("sha256").update(runtime).digest("hex");
      const id = randomUUID();
      const directory = `.research/runs/${id}`;
      await mkdir(join(root, directory), { recursive: true, mode: 0o700 });
      await writeFile(join(root, directory, runtimeFile), runtime, { mode: 0o600, flag: "wx" });
      const resultPath = `${directory}/result.json`;
      const notebookPath = `${directory}/result.ipynb`;

      const observed = await run(ctx, "uv", [
        "run", "--offline", "--no-project", "--with", join(root, directory, runtimeFile), "python", "-I", "-B", "-m", "bigdata_project.core.comparison",
        "--profile", args.profile, "--output", resultPath, "--notebook", notebookPath,
      ], exec.signal, 30_000);

      return { run_id: id, result_path: resultPath, notebook_path: notebookPath, runtime_file: runtimeFile, runtime_sha256: runtimeHash, observed };
    },
  });
}

export function architectureTool(ctx: Context) {
  return defineTool({
    name: "research_architecture",
    description: "Render and validate the project's maintained experiment-architecture specification with the installed Archify CLI. Only the fixed project diagram is rendered; arbitrary file paths, commands and candidate code are not accepted.",
    parameters: {},
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        properties: {
          artifact_path: { type: "string", required: true },
          receipt_directory: { type: "string", required: true },
        },
      },
      render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }],
    },
    async execute(_args, exec) {
      if (exec.agent && taskOf(exec.agent.session.snapshotEvents())) throw new Error("Architecture rendering is not part of a task comparison.");

      const packageRoot = dirname(profileRequire.resolve("@tt-a1i/archify-dsh/package.json"));
      const cli = join(packageRoot, "skills/archify/bin/archify.mjs");
      const receipts = `.archify/${randomUUID()}`;
      await mkdir(join(root, receipts), { recursive: true, mode: 0o700 });

      await run(ctx, "node", [
        cli, "finalize", "architecture", "docs/architecture/experiment.json",
        `${receipts}/experiment.html`, "--out-dir", receipts,
        "--quality", "showcase", "--json",
      ], exec.signal, 120_000);
      await copyFile(join(root, receipts, "experiment.html"), join(root, "docs/architecture/experiment.html"));

      return { artifact_path: "docs/architecture/experiment.html", receipt_directory: receipts };
    },
  });
}

export function apply(ctx: Context) {
  ctx.tools.register(comparisonTool(ctx));
  ctx.tools.register(architectureTool(ctx));
  ctx.tools.register(workspaceTool(ctx));
}