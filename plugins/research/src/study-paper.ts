//! Source acquisition and scientific contracts; no paper or algorithm registry.
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { lookup } from "node:dns/promises";
import type { IncomingMessage } from "node:http";
import { request } from "node:https";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { checkNotation, paperDocument } from "./notation.js";
import { z } from "zod";

export const sha = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export const identifier = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);

export const publicUrl = z.string().url().max(2000).refine(value => {
  const u = new URL(value);

  return u.protocol === "https:" && !u.username && !u.password && (!u.port || u.port === "443");
}, "A public HTTPS URL without credentials is required.");

export type Source = { url: string; sha256: string; format: "html" | "pdf"; body: string; blocks: { id: string; text: string }[] };

export const citation = z.object({ source_id: z.string().min(1).max(160), quote: z.string().min(1).max(4000) }).strict();

const condition = z.object({ name: z.string().min(1).max(160), role: z.enum(["control", "treatment", "explanatory"]),
  state: z.enum(["reported", "not_reported", "conflicting", "not_applicable"]), value: z.json(),
  evidence: z.array(citation).max(8) }).strict();

const assessment = z.object({
  status: z.enum(["supported", "uncertain", "conflicting"]),
  reason: z.string().trim().min(1).max(1000),
}).strict();

export const submissionSchema = z.object({
  title: z.string().min(1).max(300), question: z.string().min(1).max(3000),
  claims: z.array(z.object({ text: z.string().min(1).max(2000), evidence: citation, assessment }).strict()).min(1).max(30),
  methods: z.array(z.object({ id: identifier, name: z.string().min(1).max(160), evidence: citation,
    parameters: z.array(condition).max(80) }).strict()).min(2).max(64),
  conditions: z.array(condition).min(1).max(100),
  reported_results: z.array(z.object({ method: identifier, metric: z.string().min(1).max(160),
    value: z.number().finite(), unit: z.string().max(80), context: z.string().min(1).max(1000), evidence: citation, assessment }).strict()).max(200),
  coverage: z.object({ evidence: z.array(citation).min(1).max(80), exclusions: z.array(z.object({
    name: z.string().min(1).max(160), reason: z.string().min(1).max(1000), evidence: citation }).strict()).max(50) }).strict(),
  stricter_controls: z.array(z.object({ name: z.string().min(1).max(160), value: z.json(),
    rationale: z.string().min(1).max(1500) }).strict()).min(1).max(50),
  missing_parameters: z.array(z.string().min(1).max(1000)).max(100),
}).strict();

// Archived plans predate DSH assessments. Never infer support on read.
export const studyPlanSchema = submissionSchema.extend({
  claims: z.array(submissionSchema.shape.claims.element.partial({ assessment: true })).min(1).max(30),
  reported_results: z.array(submissionSchema.shape.reported_results.element.partial({ assessment: true })).max(200),
});

export type StudyPlan = z.infer<typeof studyPlanSchema>;

export const studyDraftSchema = studyPlanSchema.partial();

export type StudyDraft = z.infer<typeof studyDraftSchema>;

export const bundleSchema = z.object({
  protocol: z.string().min(1).max(65536), methods: z.string().min(1).max(65536),
  assets: z.array(z.object({ id: identifier, url: publicUrl, sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict()).max(30),
  config: z.record(z.string(), z.json()),
  variants: z.array(z.object({ id: identifier, kind: z.enum(["paper_protocol", "stricter_controls"]),
    parameters: z.record(z.string(), z.json()), deviations: z.array(z.string().min(1).max(1000)).max(50) }).strict()).min(2).max(10),
  seeds: z.array(z.number().int().min(0).max(2147483647)).min(2).max(30),
  metrics: z.array(z.object({ id: identifier, kind: z.enum(["accuracy", "mean_squared_error", "tpr_at_fpr"]),
    margin: z.number().finite().nonnegative(), rationale: z.string().min(1).max(1500) }).strict()).min(1).max(10),
  fidelity: z.enum(["paper_protocol", "adapted_experiment"]),
  reference: identifier.optional(), method_config: z.record(identifier, z.record(z.string(), z.json())).optional(),
  limitations: z.array(z.string().min(1).max(1000)).min(1).max(50),
}).strict();

export type Bundle = z.infer<typeof bundleSchema>;

export const bundleDraftSchema = bundleSchema.partial();

export function validateStudy(value: StudyPlan, source: Source): StudyPlan {
  return studyPlanSchema.parse(validateDraft(value, source));
}

// PDF text carries typographic quotes, ligatures and soft hyphen line breaks.
// Normalizing both sides keeps quote checks strict about wording, not glyphs.
export function normalizeQuote(text: string) {
  if (/\\[([]|\$/u.test(text)) return text.replace(/\s+/gu, " ").trim();

  return text.normalize("NFKC").replace(/[\u2018\u2019\u201A\u201B]/gu, "'").replace(/[\u201C\u201D\u201E]/gu, '"')
    .replace(/[\u2010-\u2015]/gu, "-").replace(/(\p{L})-\s+(\p{L})/gu, "$1$2").replace(/\s+/gu, " ").trim();
}

export function validateDraft(value: StudyDraft, source: Source): StudyDraft {
  const plan = studyDraftSchema.parse(value);
  const known = new Map(source.blocks.map(block => [block.id, block.text]));
  const ids = plan.methods?.map(m => m.id) ?? [];

  if (new Set(ids).size !== ids.length) throw new Error("Duplicate method IDs.");

  const check = (e: z.infer<typeof citation>) => {
    const text = known.get(e.source_id);

    if (!text && /^https?:/iu.test(e.source_id)) throw new Error("Use the exact block id from paper_read as source_id, not the paper URL. Check paper_quotes for the matching block.");

    if (!text || !e.quote.trim() || !normalizeQuote(text).includes(normalizeQuote(e.quote))) throw new Error(`Unverified source quote in block ${e.source_id}: "${e.quote.slice(0, 200)}". Copy it verbatim from paper_read and verify it with paper_quotes.`);
  };

  const notationErrors: string[] = [];

  function notation(path: string, input: Parameters<typeof checkNotation>[0], evidence: z.infer<typeof citation>[], verbatim = false) {
    try {
      checkNotation(input, evidence, verbatim);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      const block = evidence.map(item => item.source_id).join(",");
      notationErrors.push(`${path} (${block || "no citation"}): ${error.message}`);
    }
  }

  function conditionFields(path: string, item: z.infer<typeof condition>) {
    validateCondition(item, check);
    notation(`${path}.name`, item.name, item.evidence);
    notation(`${path}.value`, item.value, item.evidence, true);
  }

  for (const [i, claim] of (plan.claims ?? []).entries()) {
    check(claim.evidence);
    notation(`claims[${i}].text`, claim.text, [claim.evidence], true);
    notation(`claims[${i}].assessment.reason`, claim.assessment?.reason, [claim.evidence]);
  }

  for (const [i, method] of (plan.methods ?? []).entries()) {
    check(method.evidence);
    notation(`methods[${i}].name`, method.name, [method.evidence]);

    method.parameters.forEach((item, j) => conditionFields(`methods[${i}].parameters[${j}]`, item));
  }

  plan.conditions?.forEach((item, i) => conditionFields(`conditions[${i}]`, item));

  for (const [i, result] of (plan.reported_results ?? []).entries()) {
    if (plan.methods && !ids.includes(result.method)) throw new Error("Reported result refers to an unknown method.");
    check(result.evidence);

    for (const key of ["metric", "unit", "context"] as const) notation(`reported_results[${i}].${key}`, result[key], [result.evidence]);
    notation(`reported_results[${i}].assessment.reason`, result.assessment?.reason, [result.evidence]);
  }

  if (notationErrors.length) throw new Error(`Fix ${notationErrors.length} notation field(s). Copy the cited sentence verbatim for mathematical claims. ${notationErrors.slice(0, 12).join("; ")}`);

  plan.coverage?.evidence.forEach(check);
  plan.coverage?.exclusions.forEach(c => check(c.evidence));

  return plan;
}

function validateCondition(c: z.infer<typeof condition>, check: (e: z.infer<typeof citation>) => void) {
  if (c.state === "reported" && (!c.evidence.length || c.value === null)) throw new Error("Reported parameters require a value and evidence.");

  // Some tool providers serialize JSON null as a string. Only an explicitly
  // absent parameter makes that spelling unambiguous on the parsed draft.
  if (c.state === "not_reported" && c.value === "null") c.value = null;

  if (c.state === "not_reported" && c.value !== null) throw new Error(`Unreported parameters must remain null: ${c.name}. Use JSON null for value, put explanations in missing_parameters and proposed values in the implementation.`);
  c.evidence.forEach(check);
}

export function validateBundle(value: Bundle): Bundle {
  const b = bundleSchema.parse(value);

  for (const values of [b.seeds, b.variants.map(v => v.id), b.metrics.map(m => m.id), b.assets.map(a => a.id)]) {
    if (new Set<string | number>(values).size !== values.length) throw new Error("Duplicate execution identity.");
  }

  if (!b.variants.some(v => v.kind === "paper_protocol") || !b.variants.some(v => v.kind === "stricter_controls")) throw new Error("Both original and stricter-control variants are required.");

  if (b.fidelity === "paper_protocol" && b.variants.some(v => v.kind === "paper_protocol" && v.deviations.length)) throw new Error("An adapted protocol cannot claim paper fidelity.");

  return b;
}

function globalIPv4(address: string) {
  const [a, b, c] = address.split(".").map(Number);

  return a > 0 && a < 224 && a !== 10 && a !== 127 && !(a === 100 && b >= 64 && b <= 127)
    && !(a === 169 && b === 254) && !(a === 172 && b >= 16 && b <= 31)
    && !(a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99)))
    && !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100)))
    && !(a === 203 && b === 0 && c === 113);
}

// Pin the checked address into TLS; DNS cannot rebind between validation and fetch.
export async function publicBytes(value: string, signal: AbortSignal, maximum: number, redirects = 0): Promise<{ bytes: Buffer; type: string; url: string }> {
  const u = new URL(publicUrl.parse(value));
  const addresses = await lookup(u.hostname, { family: 4, all: true });

  if (!addresses.length || addresses.some(a => !globalIPv4(a.address))) throw new Error("Private or reserved network destinations are not permitted.");

  const fetch = (headers: Record<string, string>) => new Promise<IncomingMessage>((resolve, reject) => {
    const req = request({ hostname: addresses[0].address, servername: u.hostname, port: 443,
      path: u.pathname + u.search, headers: { host: u.host, "user-agent": "Evidence-Experiment/1", ...headers }, signal }, resolve);

    req.on("error", reject); req.end();
  });

  const response = await fetch({});

  if (response.statusCode && [301, 302, 303, 307, 308].includes(response.statusCode)) {
    response.destroy();

    if (redirects >= 5 || !response.headers.location) throw new Error("Source redirect limit exceeded.");

    return publicBytes(new URL(response.headers.location, u).href, signal, maximum, redirects + 1);
  }

  if (response.statusCode !== 200) {
    response.destroy();
    throw new Error(`Source download failed (${response.statusCode}).`);
  }

  const total = Number(response.headers["content-length"]);

  if (total > maximum) {
    response.destroy();
    throw new Error("Source exceeds the declared size limit.");
  }

  const etag = response.headers.etag;
  const chunks: Buffer[] = [];
  let size = 0;

  async function receive(stream: IncomingMessage) {
    for await (const chunk of stream) {
      size += chunk.length;

      if (size > maximum) throw new Error("Source exceeds the declared size limit.");
      chunks.push(chunk);
    }

    if (Number.isFinite(total) && size !== total) throw new Error("Incomplete source download.");
  }

  try {
    await receive(response);
  } catch (error) {
    signal.throwIfAborted();

    // Resume a broken body once, on the same pinned origin and strong validator.
    if (!size || !Number.isSafeInteger(total) || size >= total || !etag || !/^"[^"]+"$/u.test(etag) ||
        response.headers["accept-ranges"] !== "bytes" || response.headers["content-encoding"]) throw error;

    await delay(2000, undefined, { signal });
    const rest = await fetch({ range: `bytes=${size}-`, "if-range": etag });

    if (rest.statusCode !== 206 || rest.headers.etag !== etag || rest.headers["content-encoding"] ||
        rest.headers["content-range"] !== `bytes ${size}-${total - 1}/${total}`) {
      rest.destroy();
      throw new Error("Source changed or server did not confirm the requested byte range.");
    }

    await receive(rest);
  }

  return { bytes: Buffer.concat(chunks), type: response.headers["content-type"] ?? "", url: u.href };
}

function arxivPaper(url: string) {
  const { hostname, pathname } = new URL(publicUrl.parse(url));

  if (!/^(?:(?:www|export)\.)?arxiv\.org$/u.test(hostname)) return null;
  const match = /^\/(abs|html|pdf)\/((?:\d{4}\.\d{4,5}|[a-zA-Z][a-zA-Z.-]*\/\d{7})(?:v[1-9]\d*)?)(\.pdf)?\/?$/u.exec(pathname);

  if (!match || (match[3] && match[1] !== "pdf")) throw new Error("Provide an arXiv abstract, HTML or PDF link for a single paper.");

  return { kind: match[1], id: match[2] };
}

export function isAbstractPage(url: string) {
  return arxivPaper(url)?.kind === "abs";
}

export function parseSource(html: string, url: string): Source {
  const document = paperDocument(html);
  const article = document.querySelector("article.ltx_document");

  if (arxivPaper(url) && !Array.from(article?.querySelectorAll("section.ltx_section p") ?? []).some(p => p.textContent?.trim())) {
    throw new Error("No arXiv article body found. Abstracts and navigation pages are not full text.");
  }

  const body = article ?? document;
  const blocks: Source["blocks"] = [];

  for (const element of body.querySelectorAll("h1,h2,h3,h4,h5,p,figure.ltx_table,table,figcaption")) {
    if (element.tagName !== "FIGCAPTION" && element.closest("figcaption")) continue;

    if (element.closest("nav") || (element.tagName !== "FIGURE" && element.closest("figure.ltx_table")) || (element.tagName !== "TABLE" && element.closest("table"))) continue;
    const table = element.tagName === "TABLE" ? element : element.querySelector("table");
    const grid: string[][] = [];

    if (table) for (const [r, row] of Array.from(table.querySelectorAll("tr")).entries()) {
      grid[r] ??= []; let column = 0;

      for (const cell of Array.from(row.children)) {
        if (!["TH", "TD"].includes(cell.tagName)) continue;

        while (grid[r][column] !== undefined) column++;
        const width = Math.min(64, Math.max(1, Number(cell.getAttribute("colspan")) || 1));
        const height = Math.min(64, Math.max(1, Number(cell.getAttribute("rowspan")) || 1));

        for (let i = r; i < r + height; i++) {
          grid[i] ??= [];

          for (let j = column; j < column + width; j++) grid[i][j] = (cell.textContent ?? "").replace(/\s+/gu, " ").trim();
        }

        column += width;
      }
    }

    const raw = table ? `${element.querySelector("figcaption")?.textContent ?? ""} ${grid.map((row, i) => `row ${i}: ${row.map((v, j) => `[${j}] ${v}`).join(" | ")}`).join("\n")}` : element.textContent ?? "";
    const text = raw.replace(/\s+/gu, " ").trim();

    if (text) blocks.push({ id: `${blocks.length}:${element.id || "block"}`, text });
  }

  if (!blocks.length || blocks.length > 5000) throw new Error("No bounded text body could be extracted. Image-only or unsupported documents require a separate verified parser.");

  return { url, sha256: sha(html), format: "html", body: html, blocks };
}

export async function captureSource(url: string, signal: AbortSignal) {
  const paper = arxivPaper(url);

  if (!paper) return downloadSource(url, signal);
  const html = `https://arxiv.org/html/${paper.id}`;
  const pdf = `https://arxiv.org/pdf/${paper.id}`;

  try {
    return await downloadSource(html, AbortSignal.any([signal, AbortSignal.timeout(30000)]));
  } catch (htmlError) {
    signal.throwIfAborted();

    try {
      return await downloadSource(pdf, signal);
    } catch (pdfError) {
      signal.throwIfAborted();
      throw new Error(`Could not capture arXiv full text for ${paper.id}. HTML: ${String(htmlError)} PDF: ${String(pdfError)}`);
    }
  }
}

async function downloadSource(url: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const result = await publicBytes(url, signal, 16_000_000);
  signal.throwIfAborted();
  const paper = arxivPaper(url);
  const target = arxivPaper(result.url);

  if (paper && (target?.kind !== paper.kind || (target.id !== paper.id && target.id.replace(/v\d+$/u, "") !== paper.id))) {
    throw new Error("The redirected arXiv document does not match the requested paper and version.");
  }

  if (target?.kind === "abs") throw new Error("An abstract is not full text. Provide the arXiv paper link directly.");
  const sourceUrl = target ? result.url : url;

  if (target?.kind !== "pdf" && result.type.includes("text/html")) return parseSource(result.bytes.toString("utf8"), sourceUrl);

  if (target?.kind !== "html" && (result.type.includes("pdf") || /\.pdf(?:$|\?)/u.test(url))) return parsePdf(result.bytes, sourceUrl, signal);

  throw new Error("This source requires an HTML full text or a PDF document.");
}

/** Split extracted PDF text into page-anchored blocks; quotes must fall inside one block. */
export function parseTextBody(text: string, url: string, digest: string): Source {
  const blocks: Source["blocks"] = [];

  for (const [page, raw] of text.split("\f").entries()) {
    // Join words hyphenated across line breaks, then collapse layout whitespace.
    const cleaned = raw.replace(/\u00ad/gu, "").replace(/([a-z])-\n(?=[a-z])/gu, "$1");

    for (const paragraph of cleaned.split(/\n\s*\n/)) {
      const value = paragraph.replace(/\s+/gu, " ").trim();

      if (value.length < 40) continue;

      for (let start = 0; start < value.length; start += 4000) blocks.push({ id: `${blocks.length}:p${page + 1}`, text: value.slice(start, start + 4000) });
    }
  }

  if (!blocks.length || blocks.length > 5000) throw new Error("No bounded text body could be extracted from the PDF.");

  return { url, sha256: digest, format: "pdf", body: text, blocks };
}

function pdftotext(bytes: Buffer, signal?: AbortSignal, useProjectParser = false): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    // Reading order (poppler's default), not -layout: layout mode interleaves the
    // columns of two-column papers and breaks sentences across them.
    const program = useProjectParser ? fileURLToPath(new URL("../../../.venv/bin/python", import.meta.url)) : "pdftotext";
    const args = useProjectParser ? ["-I", "-m", "bigdata_project.research", "--pdf-text"] : ["-enc", "UTF-8", "-", "-"];
    const child = spawn(program, args, { stdio: ["pipe", "pipe", "pipe"], signal });
    const out: Buffer[] = [], errors: Buffer[] = [];

    child.on("error", (error: NodeJS.ErrnoException) => {
      if (!useProjectParser && error.code === "ENOENT") resolve(pdftotext(bytes, signal, true));
      else reject(error);
    });
    child.stdout.on("data", chunk => out.push(chunk));
    child.stderr.on("data", chunk => errors.push(chunk));
    child.on("close", code => code === 0 ? resolve(Buffer.concat(out).toString("utf8"))
      : reject(new Error(`PDF text extraction failed (${code}): ${Buffer.concat(errors).toString("utf8").slice(0, 300)}`)));
    child.stdin.on("error", reject);
    child.stdin.end(bytes);
  });
}

export async function parsePdf(bytes: Buffer, url: string, signal?: AbortSignal) {
  return parseTextBody(await pdftotext(bytes, signal), url, sha(bytes));
}
