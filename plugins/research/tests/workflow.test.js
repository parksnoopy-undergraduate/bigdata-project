import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { Context } from "@deepseek-ai/cordis";
import { SessionId } from "@deepseek-ai/dsh-session";
import SessionStore, { pluginRecordOf } from "@deepseek-ai/dsh-session-store";
import { PersistedSessionDataService } from "@deepseek-ai/dsh-session-data-persisted";
import SessionProjectionRegistry from "@deepseek-ai/dsh-session-projection";
import * as NativeToolRegistry from "@deepseek-ai/dsh-tool-registry-native";
import LocalSubprocess from "@deepseek-ai/dsh-subprocess-local";
import ToolRuntime from "@deepseek-ai/dsh-tools";
import SystemPrompt from "@deepseek-ai/dsh-system-prompt";
import { ToolCallId } from "@deepseek-ai/dsh-llm";
import * as workflow from "../src/workflow.ts";

test("workflow uses Cordis sessions, bounded Python and scoped tool", async () => {
  const ctx = new Context();
  await ctx.plugin(SessionStore).await();
  await ctx.plugin(PersistedSessionDataService).await();
  await ctx.plugin(SessionProjectionRegistry).await();
  await ctx.plugin(LocalSubprocess).await();
  await ctx.plugin(ToolRuntime).await();
  await ctx.plugin(SystemPrompt).await();
  await ctx.plugin(NativeToolRegistry).await();
  const agents = new Map();
  let route;
  let flushes = 0;
  const prompts = [];
  let model = "test-only";
  let scriptedSource;

  ctx.on("session/flush", async () => { flushes++; }, { global: true });
  ctx.provide("connection", { fetch: { register(value) { route = value;

 return () => {}; } } });
  ctx.provide("sessionController", {
    async create({ cwd, agentPreset }) {
      const id = SessionId(`session-${randomUUID()}`);
      const data = await ctx.sessionData.create(id, { cwd, agentPreset });
      const session = ctx.sessions.prepare(data, { mode: "create" });
      ctx.sessions.enter(session);
      ctx.sessions.announce(session);
      agents.set(id, { id, session, status: "idle", inbox: { nextTurn: [] }, options: {}, whenIdle: async () => {}, cancel() {} });

      return { sessionId: id };
    },
    async inspect(id) { const agent = agents.get(id);

 if (!agent) throw new Error();

 return { meta: agent.session.header, events: agent.session.snapshotEvents() }; },
    async resolveAgent(id) { return { agent: agents.get(id) }; },
    async projections() { return { kind: "sequenced", values: { modelSelection: { next: { provider: "dummy", model } } } }; },
    async prompt(request) {
      prompts.push(request);
      const agent = agents.get(request.sessionId);
      agent.script = new Promise((resolve, reject) => setTimeout(async () => {
        try {
          const callId = ToolCallId("test:scripted-proposal");
          const observation = { method: "test", task: null, dataset: null, split: null, metric: null, metric_version: null, direction: null, cutoff: null, aggregation: null, unit: null, value: "93", conditions: {}, evidence: [{ page: 1, quote: "score 93" }] };
          const args = { action: "propose", revision: 3, payload: { source_id: scriptedSource, observations: [observation] } };
          agent.session.append("tool/call", { turn: 1, step: 1, callId, name: "research_workspace", arguments: JSON.stringify(args) });

          const batch = await tools.execute({
            agent, signal: AbortSignal.timeout(30_000),
            calls: [{ type: "tool-call", id: callId, name: "research_workspace", arguments: JSON.stringify(args) }],
          });

          const result = batch.results[0]?.result;

          if (!result || result.isError) throw new Error("scripted proposal failed");
          agent.session.append("tool/result", { turn: 1, step: 1, message: { role: "tool", toolCallId: callId, content: [{ type: "text", text: JSON.stringify(result.value) }] } }, { surfaceOp: "append" });
          resolve();
        } catch (error) { reject(error); }
      }, 0));
      agent.whenIdle = () => agent.script;

      return { accepted: true };
    },
  });
  await ctx.plugin({ name: "workflow-test", inject: ["connection", "sessionController", "sessions", "subprocess"], apply: workflow.applyWorkflow }).await();
  const tools = ctx.get("tools");
  await tools.register(workflow.workspaceTool(ctx));

  const request = (method, data, query = "") => {
    const init = { method };

    if (data !== undefined) {
      init.headers = { "content-type": "application/json" };
      init.body = JSON.stringify(data);
    }

    return route.fetch(new Request(`http://localhost/api/research/workflow${query}`, init));
  };

  const post = async data => { const response = await request("POST", data);

 return [response.status, await response.json()]; };

  try {
    expect(route).toBeDefined();
    const [createStatus, created] = await post({ action: "create", payload: { title: "Research" } });
    expect(createStatus).toBe(200);
    expect(created.revision).toBe(0);
    const id = created.session_id;
    const agent = agents.get(id);
    expect(flushes).toBeGreaterThan(0);
    const payload = { name: "paper.txt", media_type: "text/plain", content_base64: Buffer.from("Private paper: score 93.").toString("base64"), access_level: "fulltext", redistribution_allowed: false };
    const [status, source] = await post({ session_id: id, revision: 0, action: "source", payload });
    expect(status).toBe(200);
    expect(source.revision).toBe(1);
    expect(source.state.sources[0].original_base64).toBe(payload.content_base64);
    const read = await request("GET", undefined, `?session=${id}`);
    expect(await read.json()).toEqual(source);
    const archive = (await post({ session_id: id, revision: 1, action: "export", payload: {} }))[1].notebook;
    const races = await Promise.all([post({ session_id: id, revision: 1, action: "import", payload: { notebook: archive } }), post({ session_id: id, revision: 1, action: "import", payload: { notebook: archive } })]);
    expect(races.map(value => value[0]).sort()).toEqual([200, 409]);
    const latest = (await (await request("GET", undefined, `?session=${id}`)).json());
    expect(latest.revision).toBe(2);
    let started;
    const spawning = new Promise(resolve => { started = resolve; });
    const spawn = ctx.subprocess.spawn.bind(ctx.subprocess);
    ctx.subprocess.spawn = spec => { const child = spawn(spec); started();

 return child; };

    const cancelledWork = post({ session_id: id, revision: 2, action: "source", payload: { ...payload, name: "cancelled.txt" } });
    await spawning;
    const stopped = await post({ session_id: id, revision: 2, action: "stop", payload: {} });
    expect(stopped[0]).toBe(200);
    expect((await cancelledWork)[0]).toBe(409);
    expect(stopped[1].revision).toBe(2);
    ctx.subprocess.spawn = spawn;

    const inspection = (await tools.execute({ agent, signal: AbortSignal.timeout(5000),
      calls: [{ type: "tool-call", id: ToolCallId("test:inspect"), name: "research_workspace", arguments: JSON.stringify({ action: "inspect", revision: 2, payload: {} }) }] })).results[0].result;

    expect(inspection.isError).toBe(false);
    expect(JSON.stringify(inspection.value)).not.toContain(payload.content_base64);
    expect(JSON.stringify(inspection.value)).not.toContain("Private paper");

    const denied = (await tools.execute({ agent, signal: AbortSignal.timeout(5000),
      calls: [{ type: "tool-call", id: ToolCallId("test:approve"), name: "research_workspace", arguments: JSON.stringify({ action: "approve", revision: 2, payload: {} }) }] })).results[0].result;

    expect(denied.isError).toBe(true);
    const invalidObservation = { method: "test", task: null, dataset: null, split: null, metric: null, metric_version: null, direction: null, cutoff: null, aggregation: null, unit: null, value: "93", conditions: {}, evidence: [{ page: 1, quote: "Absent quote" }] };
    const invalidEvidence = await post({ session_id: id, revision: 2, action: "propose", payload: { source_id: source.state.sources[0].id, observations: [invalidObservation] } });
    expect(invalidEvidence[0]).toBe(400);
    expect(invalidEvidence[1].code).toBe("invalid_evidence");
    const [extractStatus, extracted] = await post({ session_id: id, revision: 2, action: "extract", payload: { source_id: source.state.sources[0].id } });
    expect(extractStatus).toBe(403);
    expect(extracted.error).toContain("consent");
    expect(prompts).toHaveLength(0);
    expect((await post({ session_id: id, revision: 2, action: "consent", payload: { provider: "dummy", model: "different", scope: "draft_extraction" } }))[0]).toBe(409);
    const [consentStatus, consent] = await post({ session_id: id, revision: 2, action: "consent", payload: { provider: "dummy", model: "test-only", scope: "draft_extraction" } });
    expect(consentStatus).toBe(200);
    expect(consent.revision).toBe(3);
    expect(consent.extraction_consent).toMatchObject({ actor: "human", scope: "draft_extraction", model: "test-only" });
    model = "changed-model";
    expect((await post({ session_id: id, revision: 3, action: "extract", payload: { source_id: source.state.sources[0].id } }))[0]).toBe(403);
    expect(prompts).toHaveLength(0);
    model = "test-only";
    scriptedSource = source.state.sources[0].id;
    expect((await post({ session_id: id, revision: 3, action: "extract", payload: { source_id: scriptedSource } }))[0]).toBe(200);
    await agent.script;
    let completed;

    for (let n = 0; n < 50; n++) {
      completed = await (await request("GET", undefined, `?session=${id}`)).json();

      if (completed.extraction?.status !== "running") break;
      await Bun.sleep(20);
    }

    expect(completed.extraction.status).toBe("completed");
    expect(completed.state.observations).toHaveLength(1);
    expect(completed.revision).toBe(4);
    expect(prompts[0].sessionId).toBe(id);
    expect(JSON.stringify(prompts[0])).not.toContain(payload.content_base64);
    const reviewPayload = { observation_id: completed.state.observations[0].id, decision: "accepted", note: "Reviewed" };
    expect((await post({ session_id: id, revision: 4, action: "review", payload: { ...reviewPayload, actor: "forged" } }))[0]).toBe(400);
    const [reviewStatus, reviewed] = await post({ session_id: id, revision: 4, action: "review", payload: reviewPayload });
    expect(reviewStatus).toBe(200);
    expect(reviewed.state.reviews[0]).toMatchObject({ actor: "human", observation_id: reviewPayload.observation_id });
    expect(reviewed.state.reviews[0].time).toMatch(/^\d{4}-/);
    const [exportStatus, exported] = await post({ session_id: id, revision: 5, action: "export", payload: {} });
    expect(exportStatus).toBe(200);
    expect(exported.notebook.nbformat).toBe(4);
    expect(JSON.stringify(exported.notebook)).not.toContain(payload.content_base64);
    expect((await post({ session_id: id, revision: 1, action: "review", payload: {} }))[0]).toBe(409);
    expect(agent.session.snapshotEvents().filter(event => pluginRecordOf(event)?.type === "plugin:research-workflow/state")).toHaveLength(6);
  } finally { await ctx.fiber.dispose(); }
}, 60_000);

test("native DSH authenticates, restores experiment records and refuses unplanned training across restart", async () => {
  await mkdir(".research/workflow-verification", { recursive: true, mode: 0o700 });
  const home = await mkdtemp(resolve(".research/workflow-verification/dsh-"));
  const profile = resolve(home, "profiles/research");
  await mkdir(profile, { recursive: true });
  await copyFile("dsh/profiles/research/package.json", resolve(profile, "package.json"));
  await symlink(resolve("dsh/profiles/research/node_modules"), resolve(profile, "node_modules"), "dir");
  const original = await readFile("dsh/profiles/research/cordis.patch.yml", "utf8");
  await writeFile(resolve(profile, "cordis.patch.yml"), `${original}\n- id: llm-pi-ai\n  disabled: true\n`);
  const id = `session-${randomUUID()}`;
  const directory = resolve(".research/studies", id);
  // A failed software fixture, never a model extraction or training result.
  const state = { schema_version: 2, id, paper_url: "https://arxiv.org/html/2406.17216v2", created: new Date().toISOString(), revision: 0, repairs: 0, status: "failed", model: { provider: "DUMMY-restart", model: "DUMMY-no-inference" }, error: "DUMMY persistence fixture", events: [] };
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(resolve(directory, "run.json"), JSON.stringify(state), { mode: 0o600 });

  async function launch() {
    const child = Bun.spawn(["node", "node_modules/@deepseek-ai/dsh/lib/bin.js", "--profile", "research", "--no-open", "--port", "0"], { cwd: process.cwd(), env: { ...process.env, DSH_HOME: home, DSH_TELEMETRY_DISABLED: "1", ARCHIFY_UPDATE_CHECK_DISABLED: "1" }, stdout: "pipe", stderr: "pipe", signal: AbortSignal.timeout(50_000) });
    const stderr = new Response(child.stderr).text();
    let startup = "";
    let url;

    for await (const chunk of child.stdout.values({ preventCancel: true })) {
      startup += new TextDecoder().decode(chunk);
      const match = startup.match(/dsh web: (https?:\/\/\S+)/);

      if (match) { url = new URL(match[1]); break; }
    }

    if (!url) { child.kill("SIGINT"); await child.exited; await stderr; throw new Error("DSH startup failed"); }

    const drain = (async () => { for await (const chunk of child.stdout) { void chunk; } })();
    url.hostname = "127.0.0.1";
    const root = await fetch(url, { redirect: "manual" });
    const cookie = root.headers.get("set-cookie")?.split(";")[0];

    if (!cookie) { child.kill("SIGINT"); await child.exited; throw new Error("DSH authentication exchange failed"); }

    return { child, stderr, drain, origin: url.origin, cookie };
  }

  async function stop(server) { server.child.kill("SIGINT"); await server.child.exited; await server.stderr; await server.drain; }

  let server = await launch();

  try {
    const endpoint = `${server.origin}/api/experiment/run?id=${id}`;
    expect((await fetch(endpoint)).status).toBe(401);
    const page = await fetch(`${server.origin}/agent`, { headers: { cookie: server.cookie } });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("./dsh-static/");
    expect((await fetch(`${server.origin}/dsh-static/missing-file.js`)).status).toBe(404);
    const response = await fetch(endpoint, { headers: { cookie: server.cookie } });
    expect(response.status).toBe(200);
    const unplanned = { ...state, artifacts: [], can_resume: false, plan_sha256: null };
    expect(await response.json()).toEqual(unplanned);
    const rejected = await fetch(`${server.origin}/api/experiment/train`, { method: "POST", headers: { cookie: server.cookie, "content-type": "application/json" }, body: JSON.stringify({ id, revision: 0, plan_sha256: "0".repeat(64), review_sha256: "0".repeat(64) }) });
    expect(rejected.status).toBe(409);
    expect(JSON.parse(await readFile(resolve(directory, "run.json"), "utf8"))).toEqual(state);
    await stop(server);
    server = await launch();
    const restored = await fetch(`${server.origin}/api/experiment/run?id=${id}`, { headers: { cookie: server.cookie } });
    const snapshot = await restored.json();

    if (restored.status !== 200) console.info("restored response", restored.status, snapshot);
    expect(restored.status).toBe(200);
    expect(snapshot).toEqual(unplanned);
    const runs = await fetch(`${server.origin}/api/experiment/runs`, { headers: { cookie: server.cookie } });
    expect((await runs.json()).find(run => run.id === id)).toEqual({ id, created: state.created, status: "failed", title: state.paper_url, comparable: false });
  } finally { await stop(server); await rm(directory, { recursive: true }); }
}, 110_000);
