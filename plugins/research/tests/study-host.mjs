import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { EventEmitter } from "node:events";
import dns from "node:dns";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { Readable } from "node:stream";
import timers from "node:timers/promises";
import { Context } from "@deepseek-ai/cordis";
import { AgentModel, modelSelectionProjectionDefinition as selection } from "@deepseek-ai/dsh-agent";
import LocalSubprocess from "@deepseek-ai/dsh-subprocess-local";
import { SessionId } from "@deepseek-ai/dsh-session";
import SessionStore from "@deepseek-ai/dsh-session-store";
import { PersistedSessionDataService } from "@deepseek-ai/dsh-session-data-persisted";
import SessionProjectionRegistry from "@deepseek-ai/dsh-session-projection";
import * as NativeToolRegistry from "@deepseek-ai/dsh-tool-registry-native";
import LlmRuntime, { LlmAdapter, ToolCallId } from "@deepseek-ai/dsh-llm";
import ToolRuntime, { assertObjectJsonSchema, validateJsonSchemaValue } from "@deepseek-ai/dsh-tools";
import SystemPrompt from "@deepseek-ai/dsh-system-prompt";
import { createScope, scopeOf } from "@deepseek-ai/dsh-scope";
import { parseSource, sha } from "../dist/study-paper.js";
import { applyStudy, maxRepeatedToolErrors } from "../dist/study.js";

// Scripted provider and HTTP transport; real session, stream and tool services.
// No upstream inference, scientific measurements or approved execution.
test("planning preserves progress across long runs, completion and interruption", async parent => {
  for (const scenario of ["complete", "incremental", "asset-download", "asset-mismatch", "recover", "plan-errors", "implementation-errors", "incomplete", "provider-error", "stop", "long-plan", "truncated", "retry", "resume", "cancel-retry",
    "bad-quote", "stop-review", "review-conflict", "audit-conflict", "audit-corrected", "audit-tool", "abstract-only", "malformed", "asset-changed",
    "review-resume", "review-retry", "audit-retry", "busy", "cutoff", "peer-transport", "peer-rejected", "user-cancel", "peer-expired", "peer-stop-wait"]) await parent.test(scenario, async t => {
    const backoff = [2000, 4000, 8000, 16000, 32000, 64000, 128000, 256000];
    const waits = [];

    if (!["cancel-retry", "peer-stop-wait"].includes(scenario)) {
      const realDelay = timers.setTimeout;
      let now = 0;
      t.mock.method(performance, "now", () => now);
      t.mock.method(timers, "setTimeout", async (ms, value, options) => {
        if (ms < 2000 || !options?.signal) return realDelay(ms, value, options);
        options.signal.throwIfAborted();
        waits.push(ms);
        now += scenario === "peer-expired" ? 600001 : ms;
      });
    }

    const arxiv = scenario === "complete" || scenario === "abstract-only";
    const url = arxiv ? "https://arxiv.org/abs/2406.17216v2?ref=fixture#abstract" : "https://example.org/software-fixture";
    const fullText = arxiv ? "https://arxiv.org/html/2406.17216v2" : url;
    const paragraphs = Array.from({ length: 81 }, (_, i) => `<p>Software fixture paragraph ${i}. ${"Initial sentence. ".repeat(8)}Final sentence.</p>`).join("");
    const html = `<p>Not part of the paper</p><article class="ltx_document"><h1>SOFTWARE FIXTURE</h1><section class="ltx_section">${paragraphs}</section></article>`;
    const source = parseSource(html, fullText);
    const assetBytes = Buffer.from('{"software_fixture_only":true}');
    let downloads = 0;
    t.mock.method(dns.promises, "lookup", async () => [{ address: "93.184.216.34", family: 4 }]);
    t.mock.method(https, "request", (options, callback) => {
      downloads++;
      const request = new EventEmitter();
      request.end = () => queueMicrotask(() => {
        const page = scenario === "abstract-only" ? "<h1>Title</h1><p>Abstract only</p>" : html;
        const partial = options.path === "/dataset" && ["asset-download", "asset-changed"].includes(scenario);
        const resumed = partial && options.headers.range === "bytes=7-" && options.headers["if-range"] === '"fixture"';
        const asset = partial ? resumed ? assetBytes.subarray(7) : assetBytes.subarray(0, 7) : assetBytes;
        const response = Readable.from([options.path === "/dataset" ? asset : Buffer.from(page)]);
        response.statusCode = resumed ? 206 : 200;
        response.headers = partial ? { "accept-ranges": "bytes", "content-length": String(resumed ? asset.length : assetBytes.length),
          etag: resumed && scenario === "asset-changed" ? '"changed"' : '"fixture"',
          "content-range": resumed ? `bytes 7-${assetBytes.length - 1}/${assetBytes.length}` : undefined } : { "content-type": "text/html" };
        callback(response);
      });
      request.destroy = error => request.emit("error", error);

      return request;
    });
    syncBuiltinESMExports();
    const parentDirectory = resolve(".research/study-verification");
    await mkdir(parentDirectory, { recursive: true });
    const directory = await mkdtemp(join(parentDirectory, "host-"));
    const ctx = new Context();
    await ctx.plugin(SessionStore).await();
    await ctx.plugin(PersistedSessionDataService).await();
    await ctx.plugin(SessionProjectionRegistry).await();
    await ctx.plugin(SystemPrompt).await();
    await ctx.plugin(ToolRuntime).await();
    await ctx.plugin(NativeToolRegistry).await();
    await ctx.plugin(LocalSubprocess).await();
    await ctx.plugin(LlmRuntime).await();
    let scopeContext;
    await ctx.plugin({ name: "fixture-agent-scopes", inject: ["tools"], apply(inner) { scopeContext = inner; } }).await();
    const evidence = { source_id: source.blocks[0].id, quote: source.blocks[0].text };

    const plan = { title: "Software fixture, not research", question: "Exercise planning boundaries",
      claims: [{ text: "Software fixture only", evidence, assessment: { status: "uncertain", reason: "Fixture lacks scientific support" } }],
      methods: ["alpha", "beta"].map(id => ({ id, name: id, evidence, parameters: [] })),
      conditions: [{ name: "dataset", role: "control", state: "not_reported", value: null, evidence: [] }],
      coverage: { evidence: [evidence], exclusions: [] }, reported_results: [], missing_parameters: ["Software fixture only"],
      stricter_controls: [{ name: "determinism", value: { enabled: true, levels: [1, null] }, rationale: "Software fixture" }] };

    // Poison-pill bodies prove pre-approval validation does not execute code.
    const body = "    raise RuntimeError('SOFTWARE FIXTURE MUST NOT EXECUTE')\n";

    const bundle = { protocol: ["prepare", "build_model", "initialise", "predict"].map(name => `def ${name}(*args):\n${body}`).join("\n"),
      methods: `def run(*args):\n${body}`, assets: [], config: { nested: { flags: [null, true, "fixture"] } }, seeds: [1, 2],
      variants: [{ id: "reported", kind: "paper_protocol", parameters: {}, deviations: ["Software fixture"] },
        { id: "controlled", kind: "stricter_controls", parameters: {}, deviations: ["Software fixture"] }],
      metrics: [{ id: "fixture", kind: "accuracy", margin: 0, rationale: "Software fixture only" }],
      fidelity: "adapted_experiment", limitations: ["Not executable research; planning fixture only"] };

    const command = (name, args = {}) => ({ type: "tool-call", id: ToolCallId(`fixture:${randomUUID()}`), name, arguments: JSON.stringify(args) });

    const commands = [command("paper_contract"), command("paper_read", { offset: 1, limit: 40 }),
      command("paper_experiment_plan", { plan }), command("paper_resource", { url, kind: "text" }),
      command("paper_read"), command("paper_read"), command("paper_read"), command("paper_read"),
      command("paper_experiment_plan", { plan }), command("paper_implementation", { implementation: bundle })];

    if (scenario === "complete") commands.unshift(command("paper_status"),
      command("paper_quotes", { quotes: [source.blocks[0].text, "Not in the captured source"] }));

    if (["asset-download", "asset-mismatch", "asset-changed"].includes(scenario)) {
      bundle.assets = [{ id: "fixture_data", url: "https://example.org/dataset", sha256: scenario === "asset-mismatch" ? sha("incorrect fixture digest") : sha(assetBytes) }];
      commands[9] = command("paper_implementation", { implementation: bundle });
    }

    if (scenario === "long-plan") {
      plan.missing_parameters = Array.from({ length: 75 }, (_, i) => `${i}: ${'"\\📄'.repeat(150)}`);
      commands[8] = command("paper_experiment_plan", { plan: { ...plan, conditions: [{ ...plan.conditions[0], value: "null" }] } });
      commands.splice(8, 0, ...Array.from({ length: 42 }, () => command("paper_status")));
    }

    if (scenario === "truncated") commands.splice(8, 0,
      command("paper_experiment_plan", { plan: { title: plan.title } }),
      command("paper_experiment_plan", { plan: { question: plan.question } }));

    if (scenario === "incremental") {
      bundle.assets = [{ id: "fixture_data", url: "https://example.org/dataset", sha256: sha(assetBytes) }];
      const { title, question, claims, methods, ...rest } = plan;
      const { protocol, methods: code, ...settings } = bundle;
      commands.splice(8, 2, command("paper_experiment_plan", { plan: { title, question, claims }, save_only: true }),
        command("paper_experiment_plan", { plan: { methods } }), command("paper_experiment_plan", { plan: rest, save_only: true }),
        command("paper_experiment_plan", { plan: { title } }),
        command("paper_resource", { url: bundle.assets[0].url, kind: "asset" }),
        command("paper_implementation", { implementation: { protocol } }),
        command("paper_implementation", { implementation: { methods: code } }),
        command("paper_implementation", { implementation: settings }));
    }

    if (scenario === "recover") {
      const invalid = () => command("paper_read", { offset: source.blocks.length + 1 });
      commands.splice(1, 0, invalid(), invalid(), command("paper_read", { limit: 0 }));
      commands.splice(6, 0, invalid(), invalid());
      commands.splice(commands.length - 2, 0, command("paper_experiment_plan", {
        plan: { ...plan, claims: [{ ...plan.claims[0], text: "Invalid evidence fixture", evidence: { ...evidence, quote: "Not in the captured source" } }] },
      }));
      commands.splice(commands.length - 1, 0, command("paper_implementation", { implementation: { ...bundle, seeds: [] } }));
    }

    const lastPlan = commands.findLastIndex(call => call.name === "paper_experiment_plan");

    if (scenario === "complete") {
      commands[lastPlan] = command("paper_experiment_plan", { plan: { ...plan, question: "Uncorrected fixture scope", claims: [{ ...plan.claims[0], text: "Software fixture only 99%" }] } });
    }

    if (["complete", "review-conflict"].includes(scenario)) commands.splice(lastPlan + 1, 0, command("paper_experiment_plan", { plan: { claims: plan.claims } }));

    if (scenario === "complete") commands.splice(lastPlan + 1, 0,
      command("paper_experiment_plan", { plan: { question: plan.question }, save_only: true }),
      command("paper_context", { field: "question" }));

    if (scenario === "long-plan") commands.splice(lastPlan, 0,
      command("paper_experiment_plan", { plan: { missing_parameters: plan.missing_parameters } }), command("paper_context"));
    let reconstructed = "";

    if (scenario === "review-resume") commands.splice(lastPlan + 1, 0, command("paper_experiment_plan", { plan: { title: plan.title } }));

    if (scenario === "audit-corrected") commands.push(
      command("paper_implementation", { implementation: { protocol: `${bundle.protocol}\n` }, save_only: true }),
      command("paper_context", { field: "pending_review" }), command("paper_context", { field: "bundle.protocol" }));

    if (["audit-conflict", "audit-corrected"].includes(scenario)) commands.push(command("paper_implementation", { implementation: { methods: `${bundle.methods}\n` } }));
    const implementationCall = commands.findIndex(call => call.name === "paper_implementation") + 1;
    let calls = 0;
    const peers = new Map();
    const areas = ["notation", "methods", "conditions", "results"];
    const audits = ["implementation", "controls", "evaluation"];
    const attempts = new Map();

    class ScriptedProvider extends LlmAdapter {
      providerInfo() { return { id: "scripted-study", name: "Software fixture only" }; }
      async listModels() { return [await this.resolveModel()]; }
      async resolveModel() { return { provider: "scripted-study", id: "fixture", name: "Software fixture only",
        reasoning: { efforts: [{ id: "max", name: "Maximum" }] } }; }
      async *stream(options) {
        assert.equal(options.reasoningEffort, "max");
        const role = options.system?.match(/^Research team: (\w+)\./u)?.[1];

        if (role) {
          assert.deepEqual(options.tools, []);
          assert.ok(!agents.has(options.sessionId) && !peers.has(options.sessionId));
          peers.set(options.sessionId, role);
          const topics = options.system.match(/Areas: ([\w, ]+)\./u)[1].split(", ");
          assert.deepEqual(topics, role === "auditor" ? audits : areas);
          const attempt = (attempts.get(role) ?? 0) + 1;
          attempts.set(role, attempt);
          assert.equal(options.messages.length, 1);
          const input = JSON.parse(options.messages[0].content[0].text);
          const blocks = role === "reader" ? input : input.blocks;
          assert.deepEqual(blocks.map(({ id, passages }) => ({ id, text: Object.values(passages).join("") })), source.blocks);

          if (role !== "reader") {
            assert.equal(!!input.independentReading, role === "reviewer");
            assert.equal(!!input.bundle, role === "auditor");
          }

          if (scenario === "stop-review") {
            await new Promise(resolve => options.signal.addEventListener("abort", resolve, { once: true }));
            options.signal.throwIfAborted();
          }

          if (scenario === "audit-tool" && role === "auditor") yield { type: "block-end", index: 0, block: command("paper_resource", { url, kind: "text" }) };
          const checks = topics.map(area => ({ area, status: "supported", detail: `Fixture ${area}`, evidence: { source_id: blocks[1].id, passage: 2 } }));

          if (scenario === "review-resume" && role === "reviewer" && attempt <= backoff.length + 1) {
            assert.equal(options.maxTokens, attempt === 1 ? 32768 : 64000);
            assert.equal(options.system.includes("Use concise checks"), attempt > 1);
            yield { type: "block-end", index: 0, block: { type: "text", text: JSON.stringify({ checks }) } };
            yield { type: "finish", reason: { kind: "max-tokens" } };

            return;
          }

          if (["peer-rejected", "peer-expired", "peer-stop-wait"].includes(scenario) || (scenario === "peer-transport" && role === "reader" && attempt === 1)) {
            yield { type: "finish", reason: { kind: "error", failure: { code: scenario === "peer-rejected" ? "AUTH" : "STREAM_CLOSED", message: "Fixture failure" } } };

            return;
          }

          if (scenario === "bad-quote") checks[0].evidence = { ...evidence, quote: "Uncited fixture" };

          if (scenario === "audit-retry" && role === "auditor" && attempt === 1) checks.pop();

          if (scenario === "review-retry" && role === "reader" && attempt === 1) checks[0].evidence.passage = 999;

          if (scenario === "review-retry" && role === "reviewer") {
            assert.match(options.system, /at most 1000 characters/);

            if (attempt === 1) checks[0].detail = "x".repeat(1001);
            else assert.match(options.system, /Invalid checks\.0\.detail \(too_big\)/);
          }

          if (role === "reviewer" && (scenario === "review-conflict" || input.study.claims[0].text.includes("99%"))) checks[0].status = "conflict";

          if (role === "auditor" && (scenario === "audit-conflict" || (scenario === "audit-corrected" && input.bundle.methods === bundle.methods))) checks[0].status = "conflict";

          if (scenario === "complete" && role === "auditor") checks[0].status = "uncertain";
          yield { type: "block-end", index: 0, block: { type: "text", text: JSON.stringify({ checks }) } };
          yield { type: "usage", usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 } };
          yield { type: "finish", reason: { kind: "stop" } };

          return;
        }

        calls++;
        const researcher = agents.keys().next().value;
        const snapshot = JSON.parse(await readFile(join(directory, ".research/studies", researcher, "run.json"), "utf8"));
        assert.equal(options.sessionId, snapshot.study ? snapshot.team.engineer : researcher);
        const names = new Set(options.tools.map(tool => tool.name));
        assert.equal(names.has("paper_implementation"), !!snapshot.study);
        assert.equal(names.has("paper_resource"), !!snapshot.study);
        assert.equal(names.has("paper_quotes"), true);
        assert.equal(names.has("paper_status"), true);
        assert.equal(names.has("paper_experiment_plan"), !snapshot.study && snapshot.progress.next_unread_offset === null);

        if (scenario === "provider-error" && calls === 2) {
          yield { type: "usage", usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 } };
          throw new Error("SCRIPTED provider unavailable");
        }

        if (scenario === "incomplete") {
          yield { type: "block-end", index: 0, block: { type: "text", text: "SCRIPTED incomplete turn" } };
          yield { type: "finish", reason: { kind: "stop" } };

          return;
        }

        if (scenario === "stop") {
          yield { type: "block-end", index: 0, block: { type: "text", text: "SCRIPTED partial response" } };
          options.signal.throwIfAborted();
          await new Promise(resolve => options.signal.addEventListener("abort", resolve, { once: true }));
          options.signal.throwIfAborted();

          return;
        }

        const interruptions = scenario === "resume" ? backoff.length + 1 : ["retry", "cancel-retry", "busy", "cutoff", "malformed"].includes(scenario) ? 1 : 0;
        const interruptAt = ["busy", "cutoff"].includes(scenario) ? 8 : implementationCall;

        if (calls >= interruptAt && calls < interruptAt + interruptions) {
          if (scenario === "malformed") {
            yield { type: "finish", reason: { kind: "error", failure: { code: "INVALID_TOOL_ARGUMENTS", message: "Received arguments: PRIVATE_FIXTURE" } } };

            return;
          }

          if (scenario === "cutoff") {
            yield { type: "finish", reason: { kind: "max-tokens" } };

            return;
          }

          if (scenario === "busy" || scenario === "resume") {
            const failure = scenario === "busy" ? { code: "PI_AI_ERROR", message: "The service is busy right now. Please try again in a moment. Additional provider text." }
              : { code: "TIMEOUT", message: "Request timed out." };

            yield { type: "finish", reason: { kind: "error", failure } };

            return;
          }

          throw new Error("The model failed mid-stream.");
        }

        let call = commands[calls - 1 - (calls >= interruptAt ? interruptions : 0)];


        if (scenario === "plan-errors" && calls >= 9) call = calls % 2
          ? command("paper_experiment_plan", { plan: JSON.stringify(plan) }) : command("paper_context");

        if (scenario === "implementation-errors" && calls >= implementationCall) call = command("paper_implementation", { implementation: JSON.stringify(bundle) });

        if (["asset-mismatch", "asset-changed"].includes(scenario) && calls >= implementationCall) call = command("paper_implementation", { implementation: bundle });
        assert.ok(call, "The host must stop after the terminal submission");
        yield { type: "block-end", index: 0, block: call };

        if (calls === 1) yield { type: "usage", usage: { inputTokens: 30, cacheReadTokens: 60, cacheWriteTokens: 10, outputTokens: 10, totalTokens: 110 } };
        else if (calls === 3) yield { type: "usage", usage: { inputTokens: 100, cacheReadTokens: 0, outputTokens: 10, totalTokens: 110 } };
        else if (calls !== 2) yield { type: "usage", usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 } };
        yield { type: "finish", reason: { kind: "tool-calls" } };
      }
    }

    ctx.effect(() => ctx.llm.registerAdapter(["scripted-study"], new ScriptedProvider()));
    const routes = new Map();
    const agents = new Map();
    const flushes = [];
    let prompts = 0;
    ctx.on("session/flush", session => { flushes.push(session.snapshotEvents()); }, { global: true });
    ctx.provide("connection", { fetch: { register(route) { routes.set(route.path, route);

 return () => {}; } } });
    ctx.provide("agents", { get: id => agents.get(id) });
    ctx.provide("sessionController", {
      async create({ cwd, agentPreset }) {
        const id = SessionId(`session-${randomUUID()}`);
        const session = ctx.sessions.prepare(await ctx.sessionData.create(id, { cwd, agentPreset }), { mode: "create" });
        ctx.sessions.enter(session);
        ctx.sessions.announce(session);
        const abort = new AbortController();
        const scope = createScope(scopeContext, {});

        const options = { provider: "scripted-study", model: "fixture" };
        const model = new AgentModel(() => session.snapshotEvents().reduce(selection.apply, selection.init()), session, options);

        const agent = { id, session, ctx: scope.ctx, options, model, abort, idle: Promise.resolve(),
          whenIdle() { return this.idle; }, cancel() { abort.abort(); } };

        agents.set(id, agent);

        return { sessionId: id };
      },
      async projections() { return { kind: "sequenced", values: { modelSelection: { next: { provider: "scripted-study", model: "fixture" } } } }; },
      async resolveAgent(id) { return { agent: agents.get(id) }; },
      async prompt(request) {
        const turn = ++prompts;
        const agent = agents.get(request.sessionId);
        agent.idle = (async () => {
          agent.session.append("turn/start", { turn });
          let reason = { kind: "completed" };

          try {
            for (let step = 1; step <= commands.length + 12; step++) {
              const verdict = await ctx.waterfall(agent, "agent/pre-step", { agent }, async () => undefined);

              if (verdict?.kind === "reject") {
                reason = { kind: "blocked" };
                break;
              }

              agent.session.append("step/start", { turn, step });
              const content = [];
              let usage;
              let finish;

              for await (const chunk of ctx.llm.stream({ ...agent.model.current(), sessionId: agent.id,
                messages: [], tools: ctx.tools.getAll(scopeOf(agent.ctx)), signal: agent.abort.signal })) {
                if (chunk.type === "block-end") content.push(chunk.block);

                if (chunk.type === "usage") usage = chunk.usage;

                if (chunk.type === "finish") finish = chunk.reason;
              }

              if (content.length) {
                const entry = { turn, step, stream: [],
                  message: { role: "assistant", content, source: { kind: "model", provider: "scripted-study", model: "fixture" } } };

                if (usage) entry.usage = usage;

                if (agent.abort.signal.aborted) entry.interrupted = true;
                agent.session.append("assistant/message", entry, { surfaceOp: "append" });
              }

              if (!content.length) agent.session.append("assistant/attempt", { turn, step,
                stream: usage ? [{ type: "chunk", time: Date.now(), chunk: { type: "usage", usage } }] : [] });

              if (finish?.kind === "error" && ["busy", "resume", "malformed"].includes(scenario)) {
                const action = await ctx.waterfall(agent, "agent/request-error", { agent, turn, step, failure: finish.failure,
                  signal: agent.abort.signal }, async () => assert.fail("Provider retries must not stack with study retries"));

                if (action?.kind === "retry") {
                  step--;
                  continue;
                }

                reason = { kind: "error", error: finish.failure };
                break;
              }

              if (finish?.kind === "error") throw new Error(finish.failure.message);

              if (scenario === "user-cancel") {
                reason = { kind: "aborted", reason: { kind: "user" } };
                break;
              }

              if (finish?.kind === "max-tokens") {
                reason = finish;
                break;
              }

              if (agent.abort.signal.aborted) break;
              const toolCalls = content.filter(block => block.type === "tool-call");
              const batch = toolCalls.length && await ctx.tools.execute({ agent, calls: toolCalls, signal: agent.abort.signal, log: { turn, step } });

              if (scenario === "audit-corrected" && toolCalls[0]?.name === "paper_context") {
                const result = agent.session.snapshotEvents().findLast(e => e.type === "tool/result");
                const value = JSON.parse(result.data.message.content[0].text);
                const { field } = JSON.parse(toolCalls[0].arguments);

                if (field === "pending_review") assert.deepEqual(value.pending_review.map(item => item.area), ["implementation"]);

                if (field === "bundle.protocol") assert.deepEqual(value, { field, value: `${bundle.protocol}\n` });
              }

              if (scenario === "long-plan" && toolCalls[0]?.name === "paper_context") {
                const result = agent.session.snapshotEvents().findLast(e => e.type === "tool/result");
                const text = result.data.message.content[0].text;
                assert.ok(text.length < 50000);
                const page = JSON.parse(text);

                if (page.offset === 0 && !JSON.parse(toolCalls[0].arguments).cursor) {
                  commands.splice(calls, 0, command("paper_context", { cursor: page.first_cursor }));
                  agent.session.append("step/end", { turn, step });
                  continue;
                }

                assert.equal(page.offset, reconstructed.length);
                assert.ok(page.fragment.isWellFormed());
                reconstructed += page.fragment;

                if (page.cursor) commands.splice(calls, 0, command("paper_context", { cursor: page.cursor }));
                else assert.equal(reconstructed.length, page.total);
              }

              agent.session.append("step/end", { turn, step });

              if (!batch || batch.concluded) break;

              if (scenario === "truncated" && (calls === 9 || calls === 10)) {
                reason = { kind: "max-tokens" };
                break;
              }
            }
          } catch (error) { reason = { kind: "error", error: { code: ["resume", "retry", "cancel-retry", "busy"].includes(scenario) ? "PI_AI_ERROR" : "SCRIPTED", message: error.message } }; }

          agent.session.append("turn/end", { turn, reason });
        })();

        return { accepted: true };
      },
    });
    await ctx.plugin({ name: "study-host-fixture", inject: ["tools", "connection", "sessionController", "sessions", "subprocess", "agents", "llm"], apply: inner => applyStudy(inner, directory) }).await();

    for (const [name, field, payload] of [["paper_experiment_plan", "plan", plan], ["paper_implementation", "implementation", bundle]]) {
      const schema = ctx.tools.getAll().find(tool => tool.name === name).parameters;
      assertObjectJsonSchema(schema);
      assert.equal(schema.properties[field].type, "object");
      assert.equal(schema.properties.save_only.type, "boolean");

      if (field === "plan") {
        for (const key of ["claims", "reported_results"]) {
          assert.ok(schema.properties.plan.properties[key].items.required.includes("assessment"));
        }
      }

      const advertised = Object.keys(schema.properties[field].properties);

      for (const key of Object.keys(payload)) assert.ok(advertised.includes(key), `${key} must stay advertised`);

      for (const key of schema.properties[field].required ?? []) assert.ok(key in payload, `${key} is required`);
      assert.deepEqual(validateJsonSchemaValue(schema, { [field]: payload }), []);

      for (const malformed of [JSON.stringify(payload), null, [], true, 0]) {
        assert.ok(validateJsonSchemaValue(schema, { [field]: malformed }).length, "Both advertised submission contracts must reject wrong shapes");
      }
    }

    const api = async (path, body, expectedStatus) => {
      const route = routes.get(path.split("?")[0]);

      const response = await route.fetch(new Request(`http://localhost${path}`, body ? {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      } : {}));

      if (expectedStatus) assert.equal(response.status, expectedStatus, await response.clone().text());
      else assert.ok(response.ok, await response.clone().text());

      return response.json();
    };

    try {
      const admitted = await api("/api/experiment/start", { paper_url: url });
      const path = join(directory, ".research/studies", admitted.id, "run.json");

      const wait = async predicate => {
        const deadline = Date.now() + 20000;

        while (Date.now() < deadline) {
          const state = await api(`/api/experiment/run?id=${admitted.id}`);

          if (predicate(state)) return state;

          if (state.status === "failed") assert.fail(state.error);
          await new Promise(resolve => setImmediate(resolve));
        }

        assert.fail("Scripted planning did not reach the expected boundary");
      };

      if (scenario === "stop") {
        const pending = await wait(state => state.progress?.request_pending && calls === 1);
        assert.equal(pending.progress.usage_reports, 0);

        await api("/api/experiment/stop", { id: admitted.id });
      }

      if (scenario === "stop-review") {
        await wait(state => peers.size && state.progress.request_pending);
        await api("/api/experiment/stop", { id: admitted.id });
      }

      if (["cancel-retry", "peer-stop-wait"].includes(scenario)) {
        await wait(state => state.progress?.retry_message);
        await api("/api/experiment/stop", { id: admitted.id });
      }

      if (scenario === "resume") {
        const failed = await wait(state => state.status === "failed");
        assert.equal(failed.can_resume, true);
        assert.deepEqual(failed.events.filter(entry => entry.kind === "planning_retry").map(entry => entry.wait_ms), backoff);
        assert.deepEqual(waits, backoff);
        assert.ok(failed.study);
        await api("/api/experiment/resume", { id: admitted.id, requests: failed.progress.requests_started });
      }

      if (scenario === "review-resume") {
        const failed = await wait(state => state.status === "failed");
        assert.equal(failed.can_resume, true);
        assert.deepEqual(failed.study_draft, plan);
        assert.equal(failed.study, undefined);
        assert.deepEqual(failed.team.reports.map(report => report.role), ["reader"]);
        assert.deepEqual(failed.team.pending.parts, []);
        assert.equal(failed.team.pending.role, "reviewer");
        assert.doesNotMatch(failed.error, /Use concise checks/);
        assert.ok(failed.events.filter(e => e.kind === "review_retry").every(e => !/\.\.|Use concise checks/u.test(e.message)));
        assert.equal(failed.bundle, undefined);
        assert.deepEqual(waits, backoff);
        await agents.get(admitted.id).whenIdle();
        await api("/api/experiment/resume", { id: admitted.id, requests: failed.progress.requests_started - 1 }, 409);
        await api("/api/experiment/resume", { id: admitted.id, requests: failed.progress.requests_started });
      }

      const final = await wait(state => ["planned", "failed", "cancelled"].includes(state.status));

      if (scenario === "abstract-only") {
        assert.equal(final.status, "failed");
        assert.match(final.error, /Could not capture arXiv full text/);
        assert.deepEqual(https.request.mock.calls.map(call => call.arguments[0].path), ["/html/2406.17216v2", "/pdf/2406.17216v2"]);
        assert.equal(final.progress.requests_started, 0);
        assert.equal(final.paper_sha256, undefined);

        return;
      }

      await agents.get(admitted.id).whenIdle();
      await wait(state => !state.progress.request_pending && flushes.length > 0);
      const saved = JSON.parse(await readFile(path, "utf8"));
      assert.equal(prompts, agents.size + (scenario === "truncated" ? 2 : ["retry", "review-resume", "resume", "cutoff", "malformed"].includes(scenario) ? 1 : 0));

      if (scenario === "long-plan") {
        assert.deepEqual(JSON.parse(reconstructed).study.missing_parameters, plan.missing_parameters);
        assert.ok(commands.filter(c => c.name === "paper_context").length > 1);
        assert.equal(calls, commands.length);
        assert.ok(calls > 40);
        assert.equal(final.study.conditions[0].value, null);
        assert.ok(final.progress.max_requests > calls);
        assert.equal(final.progress.deadline_at, undefined);
      }

      const assetRequests = new Map([["asset-changed", 2 * maxRepeatedToolErrors], ["asset-mismatch", maxRepeatedToolErrors],
        ["asset-download", 2], ["incremental", 1]]);

      const expectedDownloads = 1 + (assetRequests.get(scenario) ?? 0);
      assert.equal(downloads, expectedDownloads, "Captured papers and fingerprinted assets must not be downloaded again");
      assert.equal(final.progress.requests_started, calls + peers.size, final.error);
      assert.ok(final.progress.responses_completed <= calls + peers.size, "Blocked local attempts are not provider responses");
      assert.ok(flushes.at(-1).some(entry => entry.type === "turn/end"));
      assert.ok(saved.events.some(event => event.kind === "model_request"), final.error);

      if (["complete", "recover", "incremental", "asset-download", "long-plan", "truncated", "retry", "resume", "audit-corrected", "review-retry", "audit-retry", "review-resume", "peer-transport", "busy", "cutoff", "malformed"].includes(scenario)) {
        assert.equal(final.status, "planned", final.error);
        assert.equal(agents.size, 2);
        assert.notEqual(final.team.engineer, admitted.id);
        assert.deepEqual(final.team.reports.map(item => item.role), ["reader", "reviewer", ...(scenario === "complete" ? ["reviewer"] : []), "auditor", ...(scenario === "audit-corrected" ? ["auditor"] : [])]);
        const extra = scenario === "review-resume" ? backoff.length + 1 : scenario === "review-retry" ? 2 : ["audit-retry", "peer-transport"].includes(scenario) ? 1 : 0;
        assert.equal(final.team.pending, undefined);
        assert.equal(peers.size, final.team.reports.length + extra);
        assert.equal(final.events.filter(event => event.kind === "review_retry").length, scenario === "review-resume" ? backoff.length : extra);

        for (const report of final.team.reports) {
          assert.deepEqual(report.checks.map(check => check.area), report.role === "auditor" ? audits : areas);
          assert.equal(peers.get(`session-${report.session}`), report.role);

          for (const item of report.checks) assert.deepEqual(item.evidence, { source_id: source.blocks[1].id, quote: "Final sentence." });
        }

        if (scenario === "review-resume") assert.equal(attempts.get("reviewer"), backoff.length + 2);

        if (scenario === "audit-corrected") {
          assert.equal(attempts.get("auditor"), 2);
          assert.equal(final.bundle.protocol, `${bundle.protocol}\n`);
          assert.equal(final.bundle.methods, `${bundle.methods}\n`);
        }

        if (["busy", "cutoff", "peer-transport", "retry", "malformed"].includes(scenario)) assert.deepEqual(waits, [2000]);

        if (scenario === "malformed") assert.doesNotMatch(JSON.stringify(final), /PRIVATE_FIXTURE/);
        assert.equal(final.events.filter(event => event.kind === "evidence_recheck").length, scenario === "complete" ? 1 : 0);
        assert.equal(final.progress.source_read, source.blocks.length);
        assert.equal(final.progress.next_unread_offset, null);
        assert.equal(final.events.filter(event => event.kind === "source_read").reduce((sum, event) => sum + event.count, 0), source.blocks.length);
        const reported = calls + peers.size - (["resume", "review-resume"].includes(scenario) ? backoff.length + 2 : ["retry", "busy", "cutoff", "peer-transport", "malformed"].includes(scenario) ? 2 : 1);
        assert.equal(final.progress.usage_reports, reported);
        assert.equal(final.progress.input_tokens, reported * 100);
        assert.equal(final.progress.cache_reports, 2);
        assert.equal(final.progress.cache_read_tokens, 60);
        assert.equal(final.progress.cache_sample_tokens, 200);
        assert.equal(final.progress.output_tokens, reported * 10);
        assert.ok(final.events.some(event => event.kind === "tool_result" && event.is_error));
        assert.equal(final.result, undefined);

        if (scenario === "complete") {
          assert.equal(final.paper_url, fullText);
          assert.equal(final.events.find(event => event.kind === "source_resolved").requested, url);
          assert.equal(source.blocks[0].text, "SOFTWARE FIXTURE");
          assert.equal(https.request.mock.calls[0].arguments[0].path, "/html/2406.17216v2");
          const run = `/api/experiment/run?id=${admitted.id}`;
          const { review, revision, plan_sha256 } = await api(run);
          assert.equal(final.study.claims[0].text, plan.claims[0].text);
          assert.equal(final.study.question, plan.question);
          assert.ok(flushes.flat().some(e => e.type === "tool/result" && e.data.message.content[0].text === JSON.stringify({ field: "question", value: final.study.question })));
          assert.doesNotMatch(JSON.stringify(review.messages), /99%/);
          assert.match(JSON.stringify(review.messages), /Fixture lacks scientific support/);
          assert.match(JSON.stringify(review.messages), /Fixture implementation/);
          assert.equal(review.ready, false);
          assert.equal(review.exploratory, false);
          assert.ok(review.next);
          const input = { id: admitted.id, revision, plan_sha256, review_sha256: review.digest };
          const blocked = await api("/api/experiment/train", input, 409);
          assert.match(blocked.error, /unresolved review items/);

          const hold = { ...input, finding_id: review.next, decision: "hold" };
          const { review: held } = await api("/api/experiment/clarify", hold);
          assert.notEqual(held.digest, review.digest);
          assert.equal(held.next, review.next);
          assert.equal(held.ready, false);
          assert.equal(held.exploratory, false);
          const adapt = { ...hold, decision: "adapt", review_sha256: held.digest };
          const { review: adapted } = await api("/api/experiment/clarify", adapt);
          assert.notEqual(adapted.digest, held.digest);
          assert.notEqual(adapted.next, review.next);
          assert.equal(adapted.exploratory, true);
          const stale = await api("/api/experiment/clarify", adapt, 409);
          assert.match(stale.error, /review has changed/);

          const refreshed = await api(run);
          assert.deepEqual(refreshed.review, adapted);
          assert.equal(refreshed.status, "planned");
          assert.equal(refreshed.revision, revision);
          assert.equal(refreshed.plan_sha256, plan_sha256);
          assert.deepEqual(refreshed.study, plan);
          assert.deepEqual(refreshed.bundle, bundle);
          assert.equal(refreshed.result, undefined);

          const frozen = join(directory, ".research/studies", admitted.id, "revision-0/plan.json");
          const envelope = JSON.parse(await readFile(frozen, "utf8"));
          assert.equal(envelope.paper_url, fullText);
          assert.deepEqual(envelope.team, final.team);
          envelope.team.reports.at(-1).checks[0].status = "supported";
          await writeFile(frozen, JSON.stringify(envelope));
          const changed = await api("/api/experiment/train", { ...input, review_sha256: adapted.digest }, 409);
          assert.match(changed.error, /independent reports have changed/);
        }

        await assert.rejects(readFile(join(directory, ".research/studies", admitted.id, "revision-0/approval.json")), /ENOENT/);

        if (scenario === "incremental" || scenario === "asset-download") {
          assert.deepEqual(final.study, plan);
          assert.deepEqual(final.bundle, bundle);
          assert.equal(final.study_draft, undefined);
          assert.equal(final.bundle_draft, undefined);

          if (scenario === "incremental") {
            const drafts = final.events.filter(event => event.kind === "plan_draft");
            assert.equal(drafts.length, 3);
            assert.deepEqual(drafts.at(-1).missing, []);
            assert.ok(final.events.indexOf(drafts.at(-1)) < final.events.findIndex(event => event.role === "reader"));
            assert.ok(final.events.some(event => event.kind === "implementation_draft"));
          }

          assert.deepEqual(await readFile(join(directory, ".research/studies", admitted.id, "revision-0/assets/fixture_data")), assetBytes);
        }
      } else {
        assert.equal(final.status, ["stop", "stop-review", "cancel-retry", "user-cancel", "peer-stop-wait"].includes(scenario) ? "cancelled" : "failed");

        if (scenario === "audit-tool") assert.match(final.error, /source-grounded report/);

        if (scenario === "bad-quote") {
          assert.deepEqual([...peers.values()], ["reader", "reader"]);
          assert.match(final.error, /reader could not verify evidence/);
          assert.doesNotMatch(final.error, /checks\[|Use a shorter/);
          assert.match(saved.events.find(e => e.kind === "review_invalid").message, /quote is not literal/);
          assert.equal(saved.team.reports.length, 0);
          assert.equal(saved.team.pending.parts.length, 0);

          // Pre-topic failures may be retried manually only for the matching peer.
          saved.id = `session-${randomUUID()}`;
          const archive = join(directory, ".research/studies", saved.id);
          await mkdir(archive);
          const record = join(archive, "run.json");
          const route = `/api/experiment/run?id=${saved.id}`;
          const request = saved.events.findLast(e => e.kind === "model_request");
          saved.error = "Independent reader did not return a complete, source-grounded report. Check every area and copy each quote exactly from its own block.";
          delete saved.team.pending;
          await writeFile(record, JSON.stringify(saved));
          assert.equal((await api(route)).can_resume, false);
          delete request.area;

          for (const [role, status, allowed] of [["reviewer", "failed", false], ["reader", "cancelled", false], ["reader", "failed", true]]) {
            request.role = role;
            saved.status = status;
            await writeFile(record, JSON.stringify(saved));
            const prior = await api(route);
            assert.equal(prior.can_resume, allowed);

            if (allowed) assert.doesNotMatch(prior.error, /copy each quote/);
            assert.equal(JSON.parse(await readFile(record, "utf8")).error, saved.error);
          }
        }

        if (["stop-review", "peer-rejected", "peer-expired", "peer-stop-wait"].includes(scenario)) assert.equal(peers.size, 1);

        if (scenario === "user-cancel") assert.equal(calls, 1);

        if (scenario === "peer-expired") assert.deepEqual(waits, [2000]);
        assert.equal(final.can_resume, scenario === "peer-expired");

        if (scenario.endsWith("-conflict")) {
          assert.match(final.error, /Unresolved .* conflict .*Planning stopped before approval/);
          assert.doesNotMatch(final.error, /Fixture/);
          assert.match(saved.error, /Fixture/);
        }

        assert.equal(final.bundle, undefined);

        if (scenario === "provider-error") {
          assert.match(final.error, /SCRIPTED provider unavailable/);
          assert.equal(final.progress.usage_reports, calls);
          assert.equal(final.progress.input_tokens, calls * 100);
        }

        if (scenario === "incomplete") assert.equal(calls, 1);

        if (scenario === "plan-errors" || scenario === "implementation-errors") {
          const name = scenario === "plan-errors" ? "paper_experiment_plan" : "paper_implementation";
          assert.match(final.error, new RegExp(`${maxRepeatedToolErrors} identical errors from ${name}`));
          assert.equal(final.progress.responses_completed, calls + peers.size);
          assert.ok(final.error.includes("expected object"));
        }

        if (["asset-mismatch", "asset-changed"].includes(scenario)) {
          assert.match(final.error, scenario === "asset-changed" ? /Source changed/ : /Proposed asset digest mismatch/);
          assert.equal(final.bundle, undefined, "Unverified data cannot become an approvable plan");
          await assert.rejects(readFile(join(directory, ".research/studies", admitted.id, "revision-0/plan.json")), /ENOENT/);
        }
      }
    } finally { await ctx.fiber.dispose(); t.mock.restoreAll(); syncBuiltinESMExports(); }
  });
});
