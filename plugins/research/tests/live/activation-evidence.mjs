// Freeze only the source evidence used by the fixed MNIST screen, never candidate code.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { normalizeQuote, sha, validateDraft } from "../../dist/study-paper.js";

const [id] = process.argv.slice(2);

assert.match(id, /^session-[a-f0-9-]{36}$/u);

const read = async name => JSON.parse(await readFile(`.research/studies/${id}/${name}.json`, "utf8"));
const [run, source] = await Promise.all([read("run"), read("source")]);

assert.equal(run.id, id);

assert.equal(source.url, run.paper_url);

assert.equal(sha(source.body), run.paper_sha256);

assert.equal(sha(JSON.stringify(source.blocks)), run.team.blocks_sha256);

assert.equal(run.progress.source_read, source.blocks.length);

const paper = source.url.split("/").at(-1);
const blocks = new Map(source.blocks.map(b => [b.id, b.text]));
const evidence = [];

function include(origin, { source_id, quote }) {
  const text = blocks.get(source_id);
  assert.ok(text && quote.trim() && normalizeQuote(text).includes(normalizeQuote(quote)));
  evidence.push({ origin, source_id, quote, text });
}

// A DSH selection is not a scientific approval. Preserve complete original blocks
// alongside any truncated literal quote selected by the researcher.
const calls = new Map();
let input = "";

for await (const chunk of process.stdin) input += chunk;

for (const line of input.trim().split("\n").filter(Boolean)) {
  const { type, data, seq } = JSON.parse(line);

  if (type === "tool/call" && data.name === "paper_quotes") {
    const quotes = JSON.parse(data.arguments).quotes;
    calls.set(data.callId, { seq, quotes });
  }

  if (type !== "tool/result" || data.message.isError || !calls.has(data.message.toolCallId)) continue;
  const selection = JSON.parse(data.message.content[0].text);
  const call = calls.get(data.message.toolCallId);

  for (const [index, item] of selection.checked.entries()) {
    if (item.accepted && item.matches === 1) {
      // The host echoes at most 160 characters; validate the original call too.
      const original = call.quotes[index].trim();
      assert.equal(original.slice(0, 160), item.quote);
      assert.ok(normalizeQuote(blocks.get(item.source_id)).includes(normalizeQuote(original)));
      include(`paper_quotes:${call.seq}`, item);
    }
  }
}

const draft = validateDraft(run.study ?? run.study_draft ?? {}, source);

for (const method of draft.methods ?? []) include(`methods:${method.id}`, method.evidence);

for (const claim of draft.claims ?? []) include("claims", claim.evidence);

for (const condition of draft.conditions ?? []) {
  for (const citation of condition.evidence) include("conditions", citation);
}

const selected = evidence.map(e => e.quote).join("\n");
let methods;
let settings;

if (paper === "2407.01012v3") {
  assert.match(selected, /Swish function/u);
  assert.match(selected, /f_\{C\}/u);
  const match = selected.match(/beta=([\d.]+)\\\) and \\\([\\]alpha=([\d.]+)\\\)/u);
  assert.ok(match, "Waiting for the trainable Swish parameters");
  settings = { beta: Number(match[1]), alpha: Number(match[2]) };
  assert.deepEqual(settings, { beta: 1, alpha: 0.1 });
  methods = ["swish", "swish-t-c"];
} else {
  assert.equal(paper, "1606.08415v5");
  assert.match(selected, /GELU/u);
  assert.match(selected, /ReLU/u);
  const definition = blocks.get("23:S3.SS1.p1.1");
  const match = definition.match(/GELUs .*?mu=(\d+),\\sigma=(\d+)/u);
  assert.ok(match && definition.includes("ReLUs"));
  settings = { mu: Number(match[1]), sigma: Number(match[2]) };
  assert.deepEqual(settings, { mu: 0, sigma: 1 });
  methods = ["relu", "gelu"];
}

const mnist = source.blocks.filter(b => /\bMNIST\b/u.test(b.text));

assert.ok(mnist.length);

const binding = { paper, session: id, paper_sha256: source.sha256, blocks_sha256: run.team.blocks_sha256,
  model: run.model, methods, settings, evidence, mnist, extraction: "DSH selections with source-checked, fixed method mapping; not a generated implementation" };

console.log(JSON.stringify(binding, null, 2));
