import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import { LlmAdapter, ToolCallId } from "@deepseek-ai/dsh-llm";
import { pluginRecordOf } from "@deepseek-ai/dsh-session-store";

// Test-only scripted responses exercise the real DSH loop, never an upstream model.
export const name = "dummy-research-provider";
export const inject = ["llm", "sessions"];

class DummyProvider extends LlmAdapter {
  scenarios = new Map();

  providerInfo() {
    return { id: "dummy-research", name: "DUMMY deterministic test provider" };
  }

  async listModels() {
    return [{ provider: "dummy-research", id: "DUMMY-workflow", name: "DUMMY workflow test" }];
  }

  async *stream(options) {
    const scenario = this.scenarios.get(options.sessionId);

    if (!scenario) throw new Error("DUMMY fixture received an unexpected session.");

    if (scenario === "cancellation") {
      options.signal.throwIfAborted();
      await new Promise(resolve => options.signal.addEventListener("abort", resolve, { once: true }));
      options.signal.throwIfAborted();

      return;
    }

    const hasResult = options.messages.some(message => message.role === "tool");

    if (scenario === "unsupported-claim" || hasResult && scenario !== "limit") {
      const followup = JSON.stringify(options.messages.at(-1)).includes("DUMMY follow-up question");

      const text = followup
        ? "DUMMY test: Answered a follow-up in the same conversation."
        : scenario === "unsupported-claim"
        ? "DUMMY test: All cases passed (an unsupported claim, not an observed result)."
        : "DUMMY test: Retrieved actual results from the comparison tool. This is a basic example, not a paper reproduction.";

      yield { type: "block-start", index: 0, blockType: "text" };
      const prefix = followup ? "DUMMY test: Answered a follow-up" : text;
      yield { type: "text-delta", index: 0, text: prefix };

      if (followup) {
        await setTimeout(1500, undefined, { signal: options.signal });
        yield { type: "text-delta", index: 0, text: text.slice(prefix.length) };
      }

      yield { type: "block-end", index: 0, block: { type: "text", text } };
      yield { type: "finish", reason: { kind: "stop" } };

      return;
    }

    const profile = JSON.stringify(options.messages).includes("text.unique_tokens/v1") ? "text.unique_tokens/v1" : "numeric.sort/v1";
    const call = { type: "tool-call", id: ToolCallId(`dummy:${randomUUID()}`), name: "research_compare_fixture", arguments: JSON.stringify({ profile }) };
    yield { type: "block-start", index: 0, blockType: "tool-call" };
    yield { type: "tool-call-delta", index: 0, id: call.id, name: call.name, argumentsDelta: call.arguments };
    yield { type: "block-end", index: 0, block: call };
    yield { type: "finish", reason: { kind: "tool-calls" } };
  }
}

export function apply(ctx) {
  const adapter = new DummyProvider();
  ctx.on("session/event", (session, event) => {
    const record = pluginRecordOf(event);

    if (record?.type === "plugin:research-comparison/task" && record.data.mode === "agent") {
      adapter.scenarios.set(session.id, ["comparison", "cancellation", "limit", "unsupported-claim"][adapter.scenarios.size]);
    }
  }, { global: true });
  ctx.effect(() => ctx.llm.registerAdapter(["dummy-research"], adapter));
}
