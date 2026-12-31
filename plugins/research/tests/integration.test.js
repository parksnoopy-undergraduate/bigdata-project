import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Context } from "@deepseek-ai/cordis";
import LocalSubprocess from "@deepseek-ai/dsh-subprocess-local";
import { ToolCallId } from "@deepseek-ai/dsh-llm";
import SessionStore from "@deepseek-ai/dsh-session-store";
import { PersistedSessionDataService } from "@deepseek-ai/dsh-session-data-persisted";
import SessionProjectionRegistry from "@deepseek-ai/dsh-session-projection";
import * as NativeToolRegistry from "@deepseek-ai/dsh-tool-registry-native";
import ToolRuntime from "@deepseek-ai/dsh-tools";
import SystemPrompt from "@deepseek-ai/dsh-system-prompt";
import * as research from "../src/index.ts";

test("DSH dispatches both trusted profiles, preserves snapshots and rejects unsupported input", async () => {
  const ctx = new Context();
  await ctx.plugin(SessionStore).await();
  await ctx.plugin(PersistedSessionDataService).await();
  await ctx.plugin(SessionProjectionRegistry).await();
  await ctx.plugin(LocalSubprocess).await();
  await ctx.plugin(SystemPrompt).await();
  await ctx.plugin(ToolRuntime).await();
  await ctx.plugin(NativeToolRegistry).await();
  await ctx.plugin(research).await();
  const tools = ctx.get("tools");

  try {
    expect(tools.getAll().map(tool => tool.name).sort()).toEqual([
      "research_architecture", "research_compare_fixture", "research_workspace",
    ]);

    for (const profile of ["numeric.sort/v1", "text.unique_tokens/v1"]) {
      const result = (await tools.execute({
        calls: [{ type: "tool-call", id: ToolCallId(`test:${profile}`), name: "research_compare_fixture", arguments: JSON.stringify({ profile }) }],
        signal: AbortSignal.timeout(30_000),
      })).results[0].result;

      expect(result.isError).not.toBe(true);

      const value = result.value;
      const saved = JSON.parse(await readFile(value.result_path, "utf8"));
      const notebook = JSON.parse(await readFile(value.notebook_path, "utf8"));

      expect(value.observed).toEqual(saved);
      const runtime = await readFile(join(dirname(value.result_path), value.runtime_file));
      expect(createHash("sha256").update(runtime).digest("hex")).toBe(value.runtime_sha256);
      expect(saved).toMatchObject({ scope: "engineering_fixture", not_a_paper_reproduction: true });
      expect(saved.runs).toHaveLength(2);

      const snapshot = notebook.cells.find(cell => cell.id === "observed-snapshot").source.join("").split("```json\n")[1].split("\n```")[0];

      expect(JSON.parse(snapshot)).toEqual(saved);
      expect(notebook.cells.filter(cell => cell.cell_type === "code").every(cell => cell.execution_count === null && cell.outputs.length === 0)).toBe(true);
    }

    const invalid = (await tools.execute({
      calls: [{ type: "tool-call", id: ToolCallId("test:invalid"), name: "research_compare_fixture", arguments: JSON.stringify({ profile: "untrusted.py" }) }],
      signal: AbortSignal.timeout(1000),
    })).results[0].result;

    expect(invalid.isError).toBe(true);

    const cancelled = (await tools.execute({
      calls: [{ type: "tool-call", id: ToolCallId("test:cancelled"), name: "research_compare_fixture", arguments: JSON.stringify({ profile: "numeric.sort/v1" }) }],
      signal: AbortSignal.abort(),
    })).results[0].result;

    expect(cancelled.isError).toBe(true);

    const diagram = (await tools.execute({
      calls: [{ type: "tool-call", id: ToolCallId("test:architecture"), name: "research_architecture", arguments: "{}" }],
      signal: AbortSignal.timeout(120_000),
    })).results[0].result;

    expect(diagram.isError).not.toBe(true);
    expect(diagram.value.artifact_path).toBe("docs/architecture/experiment.html");

    const receipt = JSON.parse(await readFile(join(diagram.value.receipt_directory, "experiment.finalize-summary.json"), "utf8"));

    expect(receipt).toMatchObject({ ok: true, gates: { validate: "pass", "deliver": "pass", check: "pass", "browser-check": "pass" } });
    expect(await readFile(diagram.value.artifact_path, "utf8")).toBe(await readFile(join(diagram.value.receipt_directory, "experiment.html"), "utf8"));
    expect(await readFile(diagram.value.artifact_path, "utf8")).not.toContain("/home/");
  } finally {
    await ctx.fiber.dispose();
  }
}, 150_000);