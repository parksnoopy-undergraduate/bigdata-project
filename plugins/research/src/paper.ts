import { createHash } from "node:crypto";
import { checkNotation, paperDocument } from "./notation.js";
import { z } from "zod";

export const paperUrl = "https://arxiv.org/html/2402.09353v6";
const citation = z.object({ source_id: z.string().min(1).max(160), quote: z.string().min(1).max(4000) }).strict();
const reportedNumber = z.object({ value: z.number().finite(), evidence: citation }).strict();
const reportedText = z.object({ value: z.string().min(1).max(300), evidence: citation }).strict();

export const paperPlanSchema = z.object({
  title: z.string().min(1).max(300),
  claim: z.object({ text: z.string().min(1).max(2000), evidence: citation }).strict(),
  experiment: z.literal("commonsense_reasoning"),
  model: reportedText, dataset: reportedText, optimizer: reportedText, scheduler: reportedText,
  rank: reportedNumber, alpha: reportedNumber, dropout: reportedNumber,
  learning_rate_lora: reportedNumber.nullable(), learning_rate_dora: reportedNumber,
  batch_size: reportedNumber, epochs: reportedNumber, warmup_steps: reportedNumber,
  targets: z.object({ value: z.array(z.enum(["q_proj", "k_proj", "v_proj", "o_proj", "up_proj", "down_proj", "gate_proj"])).min(1).max(7), evidence: citation }).strict(),
  missing_parameters: z.array(z.string().min(1).max(300)).max(20),
}).strict();

export type PaperPlan = z.infer<typeof paperPlanSchema>;

export type Block = { id: string; text: string };

export type Paper = { url: string; sha256: string; html: string; blocks: Block[] };

export function normalize(text: string) { return text.replace(/\s+/gu, " ").trim(); }

export function parsePaper(html: string): Paper {
  const document = paperDocument(html);
  const blocks: Block[] = [];

  for (const el of document.querySelectorAll("h1,h2,h3,p.ltx_p,figure.ltx_table")) {
    if (el.closest(".ltx_bibliography") || (el.tagName !== "FIGURE" && el.closest("figure.ltx_table"))) continue;
    const table = el.querySelector("table");
    const grid: string[][] = [];

    if (table) {
      for (const [i, row] of Array.from(table.querySelectorAll("tr")).entries()) {
        grid[i] ??= [];
        let column = 0;

        for (const cell of Array.from(row.children)) {
          if (cell.tagName !== "TH" && cell.tagName !== "TD") continue;

          while (grid[i][column] !== undefined) column++;
          const width = Math.min(64, Math.max(1, Number(cell.getAttribute("colspan")) || 1));
          const height = Math.min(64, Math.max(1, Number(cell.getAttribute("rowspan")) || 1));

          for (let r = i; r < i + height; r++) {
            grid[r] ??= [];

            for (let c = column; c < column + width; c++) grid[r][c] = normalize(cell.textContent ?? "");
          }

          column += width;
        }
      }
    }

    const text = table ? `${el.querySelector("figcaption")?.textContent ?? ""}\n${grid.map((row, i) => `${i}: ${row.map((cell,j) => `[${j}] ${cell}`).join(" | ")}`).join("\n")}` : el.textContent ?? "";

    if (!normalize(text)) continue;
    blocks.push({ id: el.id || `block-${blocks.length}`, text: normalize(text) });
  }

  if (!blocks.length || !blocks.some(b => b.text.includes("DoRA"))) throw new Error("Could not read the DoRA paper.");

  return { url: paperUrl, sha256: createHash("sha256").update(html).digest("hex"), html, blocks };
}

export async function fetchPaper(signal: AbortSignal): Promise<Paper> {
  const response = await fetch(paperUrl, { redirect: "error", signal, headers: { "user-agent": "LoRA-DoRA-Experiment/0.1" } });

  if (!response.ok || !response.headers.get("content-type")?.includes("text/html")) throw new Error(`Paper download failed (${response.status})`);
  const reader = response.body?.getReader();

  if (!reader) throw new Error("The paper has no body text.");
  const parts: Uint8Array[] = []; let size = 0;

  try { for (;;) { const next = await reader.read();

 if (next.done) break; size += next.value.byteLength;

 if (size > 3_000_000) throw new RangeError("The paper exceeds the 3 MB limit."); parts.push(next.value); } }
  finally { await reader.cancel(); reader.releaseLock(); }

  return parsePaper(Buffer.concat(parts, size).toString("utf8"));
}

export function validatePaperPlan(value: PaperPlan, paper: Pick<Paper,"blocks">): PaperPlan {
  const plan = paperPlanSchema.parse(value);

  const evidence = [plan.claim.evidence, ...[plan.model, plan.dataset, plan.optimizer, plan.scheduler,
    plan.rank, plan.alpha, plan.dropout, plan.learning_rate_dora, plan.batch_size, plan.epochs, plan.warmup_steps, plan.targets].map(item => item.evidence)];

  if (plan.learning_rate_lora) evidence.push(plan.learning_rate_lora.evidence);

  for (const e of evidence) {
    const block = paper.blocks.find(b => b.id === e.source_id);

    if (!block || !normalize(block.text).includes(normalize(e.quote))) throw new Error(`Quote does not match the source: ${e.source_id}`);
  }

  checkNotation(plan.claim.text, [plan.claim.evidence], true);

  if (plan.optimizer.value.toLowerCase() !== "adamw") throw new Error("The training engine requires AdamW.");

  if (plan.scheduler.value.toLowerCase() !== "linear") throw new Error("The training engine requires a linear learning rate schedule.");

  if (!Number.isInteger(plan.rank.value) || plan.rank.value < 1 || plan.rank.value > 64 || !Number.isInteger(plan.batch_size.value) || plan.batch_size.value < 1 || plan.batch_size.value > 64 || !Number.isInteger(plan.epochs.value) || plan.epochs.value < 1 || plan.epochs.value > 10 || !Number.isInteger(plan.warmup_steps.value) || plan.warmup_steps.value < 0 || plan.warmup_steps.value > 10000) throw new Error("An integer training setting from the paper is outside the supported range.");

  if (plan.alpha.value <= 0 || plan.alpha.value > 128 || plan.dropout.value < 0 || plan.dropout.value >= 0.5 || [plan.learning_rate_lora?.value ?? plan.learning_rate_dora.value,plan.learning_rate_dora.value].some(v => v <= 0 || v > 0.01)) throw new Error("A floating-point training setting from the paper is outside the supported range.");

  if (plan.learning_rate_lora === null && !plan.missing_parameters.some(v => /LoRA/iu.test(v))) throw new Error("List the unreported LoRA learning rate in missing_parameters.");

  for (const key of ["rank","alpha","dropout","learning_rate_lora","learning_rate_dora","batch_size","epochs","warmup_steps"] as const) {
    const item=plan[key];

if(!item)continue;
    const numbers=normalize(item.evidence.quote).replaceAll("−","-").match(/\d+(?:\.\d+)?(?:e[+-]?\d+)?/giu) ?? [];

    if(!numbers.some(v=>Number(v)===item.value))throw new Error(`Value not found in quote: ${key}`);
  }

  if (new Set(plan.targets.value).size !== plan.targets.value.length) throw new Error("Duplicate adapter target.");

  return plan;
}

export function executablePlan(paper: Pick<Paper,"sha256">, plan: PaperPlan) {
  return { schema_version: 1, paper_url: paperUrl, paper_sha256: paper.sha256,
    rank: plan.rank.value, alpha: plan.alpha.value, dropout: plan.dropout.value,
    lr_lora: plan.learning_rate_lora?.value ?? plan.learning_rate_dora.value, lr_dora: plan.learning_rate_dora.value,
    batch_size: plan.batch_size.value, epochs: plan.epochs.value, warmup_steps: plan.warmup_steps.value,
    target_modules: plan.targets.value, seed: 42, max_steps: 128, sequence_length: 128, eval_cases: 4 };
}
