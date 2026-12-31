import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Context } from "@deepseek-ai/cordis";
import type { SessionRequestId } from "@deepseek-ai/dsh-api-session-controller";
import { brandString } from "@deepseek-ai/dsh-brand";
import type {} from "@deepseek-ai/dsh-client-connection";
import * as FrontendStatic from "@deepseek-ai/dsh-host-frontend-static";
import type { WebEntryUrl } from "@deepseek-ai/dsh-host-webserver";
import { ToolCallId } from "@deepseek-ai/dsh-llm";
import { SessionId } from "@deepseek-ai/dsh-session";
import type { SessionEvent } from "@deepseek-ai/dsh-session";
import { appendPluginRecord, pluginRecordOf } from "@deepseek-ai/dsh-session-store";
import type { WebStartupValues } from "@deepseek-ai/dsh-web-app/startup";
import { z } from "zod";
import { comparisonSchema, taskSchema, type Comparison, type ProjectView, type Task } from "./contracts.js";
import { root, taskOf } from "./index.js";
import { applyWorkflow } from "./workflow.js";
import { serveStatic } from "./static.js";

export const name = "research-workspace";
export const inject = ["webServer", "connection", "webStartup", "sessionController", "agents", "sessions", "subprocess"];

const completionSchema = z.object({
  status: z.enum(["Completed", "Failed", "Cancelled"]), comparison: comparisonSchema.optional(),

});

type Completion = z.infer<typeof completionSchema>;

async function requestJson(request: Request) {
  if (!request.headers.get("content-type")?.startsWith("application/json")) throw new SyntaxError("Expected JSON.");

  const reader = request.body?.getReader();

  if (!reader) throw new SyntaxError("Missing request body.");

  const chunks: Uint8Array[] = [];
  let size = 0;

  try {
    for (;;) {
      const { value, done } = await reader.read();

      if (done) break;
      size += value.byteLength;

      if (size > 1024) {
        await reader.cancel();
        throw new RangeError("Research request exceeds its byte limit.");
      }

      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    webStartup: WebStartupValues;
  }
}

declare module "@deepseek-ai/dsh-session/types" {
  interface PluginRecordMap {
    "plugin:research-comparison/task": Task;
    "plugin:research-comparison/completion": Completion;
  }
}


function comparisonOf(events: readonly SessionEvent[], task: Task) {
  const calls = new Set(events.flatMap(event => event.type === "tool/call" &&
    event.data.name === "research_compare_fixture" ? [event.data.callId] : []));

  let comparison: Comparison | undefined;

  for (const event of events) {
    if (event.type !== "tool/result" || event.data.message.isError || !calls.has(event.data.message.toolCallId)) continue;

    for (const block of event.data.message.content) {
      if (block.type !== "text") continue;

      try {
        const parsed = comparisonSchema.safeParse(JSON.parse(block.text));

        if (parsed.success && parsed.data.observed.runs.every(run => run.profile_id === task.profile)) comparison = parsed.data;
      } catch { /* Non-JSON tool text is not an observation. */ }
    }
  }

  return comparison;
}

export function apply(ctx: Context) {
  applyWorkflow(ctx);
  const pending = new Map<SessionId, AbortController>();
  const tasks = new Set<Promise<void>>();
  const appUrl = () => ctx.webStartup.publicUrl ?? ctx.webServer.getOrigin();
  ctx.provide("webApp", { getAdvertisedUrl: appUrl });
  ctx.plugin(FrontendStatic, { distIndex: join(process.env.RESEARCH_UI_DIST ?? join(root, "ui/dist"), "index.html") });

  const gpuSchema = z.object({
    runtime: z.literal("native-wgpu"), hardware_gpu_detected: z.boolean(),
    training_verified: z.literal(false), cpu_training_fallback: z.literal(false),
    adapters: z.array(z.object({ name: z.string(), backend: z.string(), device_type: z.string(), hardware: z.boolean() })).max(32),
  });

  let gpuProbe: Promise<z.infer<typeof gpuSchema>> | undefined;
  let gpuProbeAt = 0;
  ctx.effect(() => ctx.connection.fetch.register({
    methods: ["GET"], path: "/api/research/gpu", requestBody: "buffered",
    fetch: async () => {
      const executable = process.env.RESEARCH_NATIVE_EXECUTABLE;

      if (!executable) return Response.json({ message: "Open the desktop app to check GPU availability." }, { status: 503 });

      if (!gpuProbe || Date.now() - gpuProbeAt > 30_000) {
        gpuProbeAt = Date.now();
        gpuProbe = (async () => {
          const child = ctx.subprocess.spawn({
            argv: [executable, "--gpu-info"], cwd: root,
            stdio: { stdin: "ignore", stdout: { maxBytes: 16_384 }, stderr: { maxBytes: 65_536 } },
            signal: AbortSignal.timeout(12_000), graceMs: 1000,
          });

          try {
            const outcome = await child.done;
            const output = child.collected.stdout?.readFrom(0);

            if (outcome.exitCode !== 0 || !output || output.lossy) throw new Error("Native inspection failed.");

            return gpuSchema.parse(JSON.parse(output.text));
          } finally {
            child.terminate();
            await child.waitForExit(AbortSignal.timeout(5000));
          }
        })();
      }

      try { return Response.json(await gpuProbe); }
      catch { return Response.json({ message: "Could not query GPU devices. Check driver installation and device permissions. Training did not fall back to the CPU." }, { status: 503 }); }
    },
  }));

  const nativeIndex = join(dirname(createRequire(import.meta.url).resolve("@deepseek-ai/dsh-web-frontend/package.json")), "dist/index.html");

  for (const route of [{ kind: "exact", path: "/agent" }, { kind: "prefix", path: "/dsh-static" }] as const) {
    ctx.effect(() => ctx.webServer.register({
      ...route,
      auth: route.kind === "exact" ? "required" : "anonymous",
      handler: async (request, response, peer) => {
        if (request.method !== "GET" && request.method !== "HEAD") {
          response.writeHead(405);
          response.end();

          return;
        }

        const path = route.kind === "exact" ? "/index.html" : decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname.slice(route.path.length));
        await serveStatic(request, response, path, dirname(nativeIndex), nativeIndex,
          (html, peer) => ctx.webServer.renderIndex(html.replaceAll('="./', '="./dsh-static/'), peer)
            .replace(/<head(?:\s[^>]*)?>/i, head => `${head}<base href="${route.kind === "exact" ? "./" : "../"}">`),
          peer);
      },
    }));
  }

  ctx.on("agent/pre-step", async ({ agent }, next) => {
    if (agent.session.header.cwd !== root || !agent.session.snapshotEvents().some(event => pluginRecordOf(event)?.type === "plugin:research-comparison/task")) return next();

    const events = agent.session.snapshotEvents();
    const turn = events.findLastIndex(event => event.type === "turn/start");

    return events.slice(turn + 1).filter(event => event.type === "step/start").length >= 2 ? { kind: "reject" } : next();
  }, { global: true });

  ctx.effect(() => async () => {
    for (const controller of pending.values()) controller.abort();
    await Promise.allSettled(tasks);
  });

  async function inspect(id: string) {
    const sessionId = SessionId(z.string().regex(/^session-[0-9a-f-]{36}$/).parse(id));
    const found = await ctx.sessionController.resolveAgent(sessionId);

    if ("error" in found) throw found.error;

    const session = found.agent.session;

    if (session.header.cwd !== root || session.header.agentPreset !== "research") throw new Error("Session does not belong to this workspace.");

    const events = session.snapshotEvents();
    const task = taskOf(events);

    if (!task) throw new Error("This session is not a research comparison.");

    return { sessionId, state: { events }, task };
  }

  async function view(id: string): Promise<ProjectView> {
    const { sessionId, state, task } = await inspect(id);
    const agent = ctx.agents.get(sessionId);
    const end = state.events.findLast(event => event.type === "turn/end");
    const live = pending.has(sessionId) || agent?.status === "running" || !!agent?.inbox.nextTurn.length;
    let comparison = comparisonOf(state.events, task);
    let status: ProjectView["status"] = live ? "Running" : "Interrupted";
    const logs: string[] = [];
    const notes: string[] = [];

    for (const event of state.events) {
      const record = pluginRecordOf(event);

      if (record?.type === "plugin:research-comparison/completion") {
        const completed = completionSchema.parse(record.data);
        status = completed.status;
        comparison = completed.comparison;


      }

      if (event.type === "tool/call") logs.push(`Running tool: ${event.data.name}`);

      if (event.type === "tool/result") logs.push(event.data.message.isError ? "Tool failed" : "Tool completed");

      if (event.type === "assistant/message") {
        notes.push(...event.data.message.content.flatMap(block => block.type === "text" ? [block.text] : []));
      }
    }

    if (task.mode === "agent" && end?.type === "turn/end" && !live) {
      switch (end.data.reason.kind) {
        case "completed": status = comparison ? "Completed" : "No comparison"; break;
        case "aborted": status = "Cancelled"; break;
        case "error": status = "Failed"; logs.push("The AI request failed. It was not retried automatically."); break;
        case "blocked": case "max-tokens": status = "Blocked"; logs.push("The AI execution limit was reached."); break;
        default: status = "Interrupted";
      }
    }

    // An agent's statement is never substituted for a tool-produced observation.
    if (comparison && !comparison.observed.runs.every(run => run.profile_id === task.profile)) throw new Error("Comparison profile mismatch.");

    const snapshot: ProjectView = { session_id: sessionId, task, status, logs, notes };

    if (comparison) snapshot.comparison = comparison;

    return snapshot;
  }

  async function start(task: Task) {
    const created = await ctx.sessionController.create({ cwd: root, agentPreset: "research" });
    const found = await ctx.sessionController.resolveAgent(created.sessionId);

    if ("error" in found) throw found.error;

    const agent = found.agent;
    appendPluginRecord(agent.session, "plugin:research-comparison/task", task);

    if (!await ctx.sessions.flush(agent.session)) throw new Error("Could not save the comparison session.");

    if (task.mode === "fixture") {
      const controller = new AbortController();
      pending.set(agent.id, controller);

      const work = (async () => {
        try {
          const batch = await agent.ctx.tools.execute({
            agent, signal: controller.signal,
            calls: [{
              type: "tool-call", id: ToolCallId(`fixture:${randomUUID()}`), name: "research_compare_fixture",
              arguments: JSON.stringify({ profile: task.profile }),
            }],
          });

          const result = batch.results[0]?.result;

          controller.signal.throwIfAborted();

          if (!result || result.isError) throw new Error(`Comparison failed: ${result?.error.message ?? "no result"}`);

          appendPluginRecord(agent.session, "plugin:research-comparison/completion", {
            status: "Completed", comparison: comparisonSchema.parse(result.value),
          });
        } catch (error) {
          if (!controller.signal.aborted && error instanceof Error) ctx.logger.warn(`Fixture failed: ${error.message}`);

          appendPluginRecord(agent.session, "plugin:research-comparison/completion", {
            status: controller.signal.aborted ? "Cancelled" : "Failed",
          });
        } finally {
          try { await ctx.sessions.flush(agent.session); }
          finally { pending.delete(agent.id); }
        }
      })();

      tasks.add(work);
      void work.finally(() => tasks.delete(work)).catch(() => ctx.logger.warn("Could not persist comparison completion."));
    } else {
      agent.options.maxTokens = 2048;

      try {
        await ctx.sessionController.prompt({
          sessionId: agent.id, requestId: brandString<SessionRequestId>(`research:${randomUUID()}`), mode: "queue",
          content: [{ type: "text", text: `Run research_compare_fixture exactly once for the selected task ${task.profile}. Briefly explain the actual output, independent evaluation and limits of interpretation in English. Do not run other tasks, create diagrams or execute generated code. Do not claim to have reproduced a paper.` }],
        }, AbortSignal.timeout(5000));
      } catch (error) {
        if (error instanceof Error) ctx.logger.warn(`Could not admit the agent workflow: ${error.message}`);
        appendPluginRecord(agent.session, "plugin:research-comparison/completion", { status: "Failed" });
        await ctx.sessions.flush(agent.session);
      }

      const deadline = setTimeout(() => agent.cancel({ kind: "hook", reason: "Research workflow time limit." }), 120_000);
      deadline.unref();
      const work = agent.whenIdle().then(async () => { await ctx.sessions.flush(agent.session); }).finally(() => clearTimeout(deadline));
      tasks.add(work);
      void work.finally(() => tasks.delete(work)).catch(() => ctx.logger.warn("Could not persist the agent workflow."));
    }

    return { session_id: agent.id };
  }

  async function artifact(id: string, portable: boolean) {
    const snapshot = await view(id);
    const result = snapshot.comparison;

    if (!result) throw new Error("No observed comparison is available.");

    const observed = JSON.parse(await readFile(join(root, result.result_path), "utf8"));

    if (!isDeepStrictEqual(observed, result.observed)) throw new Error("Saved comparison no longer matches its session.");

    const notebook = JSON.parse(await readFile(join(root, result.notebook_path), "utf8"));

    if (portable) {
      const wheel = await readFile(join(root, dirname(result.result_path), result.runtime_file));

      if (createHash("sha256").update(wheel).digest("hex") !== result.runtime_sha256) throw new Error("The recorded comparison runtime is no longer available.");

      notebook.cells.splice(1, 0, {
        id: "fixture-runtime", cell_type: "code", metadata: {}, execution_count: null, outputs: [],
        source: [
          "# Exact recorded runtime. Reruns are exploratory; saved observations are unchanged.\n",
          "import base64, hashlib, sys, tempfile\nfrom pathlib import Path\n",
          "if sys.version_info < (3, 13):\n    raise RuntimeError('Choose Python 3.13 or newer.')\n",
          `_runtime = base64.b64decode(${JSON.stringify(wheel.toString("base64"))}, validate=True)\n`,
          `assert hashlib.sha256(_runtime).hexdigest() == ${JSON.stringify(result.runtime_sha256)}\n`,
          "_fixture_directory = tempfile.TemporaryDirectory(prefix='research-fixture-')\n",
          `_wheel = Path(_fixture_directory.name) / ${JSON.stringify(result.runtime_file)}\n_wheel.write_bytes(_runtime)\n`,
          "for _module in tuple(sys.modules):\n    if _module == 'bigdata_project' or _module.startswith('bigdata_project.'):\n        del sys.modules[_module]\n",
          "sys.path.insert(0, str(_wheel))\n",
        ],
      });
    }

    return notebook;
  }

  const routes = [
    { path: "/api/research/run", methods: ["POST"] as const, fetch: async (request: Request) => {
      return Response.json(await start(taskSchema.parse(await requestJson(request))), { status: 202 });
    } },
    { path: "/api/research/project", methods: ["GET"] as const, fetch: async (request: Request) => Response.json(await view(new URL(request.url).searchParams.get("session") ?? "")) },
    { path: "/api/research/stop", methods: ["POST"] as const, fetch: async (request: Request) => {
      const input = z.object({ session: z.string() }).strict().parse(await requestJson(request));
      const { sessionId } = await inspect(input.session);
      const controller = pending.get(sessionId);

      if (controller) controller.abort();
      else ctx.agents.get(sessionId)?.cancel({ kind: "user" });

      return Response.json({ accepted: true });
    } },
    { path: "/api/research/notebook", methods: ["GET"] as const, fetch: async (request: Request) => {
      const query = new URL(request.url).searchParams;

      return Response.json(await artifact(query.get("session") ?? "", query.get("portable") === "1"));
    } },
  ];

  for (const route of routes) {
    ctx.effect(() => ctx.connection.fetch.register({
      ...route, requestBody: route.methods[0] === "POST" ? "streaming" : "buffered",
      fetch: async request => {
        try { return await route.fetch(request); }
        catch (error) {
          const invalid = error instanceof z.ZodError || error instanceof SyntaxError;

          if (!invalid && error instanceof Error) ctx.logger.warn(`Research operation failed: ${error.message}`);

          return Response.json({ error: invalid ? "Invalid research request." : "Research record or operation is unavailable. Check the run log and retry explicitly." }, { status: error instanceof RangeError ? 413 : invalid ? 400 : 409 });
        }
      },
    }));
  }

  void ctx.get("loader")?.await().then(() => {
    const entries: WebEntryUrl[] = [];
    const announced = new URL(appUrl());

    if (announced.hostname === "0.0.0.0") announced.hostname = "127.0.0.1";
    ctx.emit(ctx.webServer, "webserver/entry-url", announced.href, entries);

    for (const entry of entries) if (entry.open) console.log(`${entry.label}: ${entry.url}`);
  });
}
