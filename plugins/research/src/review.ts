//! Only the host can create review surfaces or resolve a clarification.
import { z } from "zod";
import { sha } from "./study-paper.js";
import type { Finding } from "./verification.js";

const digest = z.string().regex(/^[0-9a-f]{64}$/);

export const admission = z.object({ id: z.string().regex(/^session-[0-9a-f-]{36}$/), revision: z.number().int().nonnegative(),
  plan_sha256: digest, review_sha256: digest }).strict();

export const clarification = admission.extend({ finding_id: z.string().min(1).max(512), decision: z.enum(["adapt", "hold"]) });
const answer = clarification.pick({ finding_id: true, decision: true, review_sha256: true }).extend({ at: z.string().datetime() }).strict();
export const historySchema = z.array(answer).max(10000);

type History = z.infer<typeof historySchema>;

function questionGroup(finding: Finding) {
  if (finding.level !== "ask") return finding.id;
  const [section, owner] = finding.id.split(".");

  if (section === "methods" || section === "variants") return `${section}.${owner}`;

  if (["claims", "conditions", "reported_results"].includes(section)) return section;

  return finding.id;
}

// A decision changes which claims are admissible, never what the paper said.
export function reviewSurface(id: string, revision: number, plan: string, findings: Finding[], history: History) {
  const groups = Array.from(Map.groupBy(findings, questionGroup).values());
  const pending = groups.map(group => group[0]).filter(item => item.level === "ask");
  const decisions = new Map<string, "hold" | "adapt">();
  const surfaceId = `${id}-${revision}`;
  const catalogId = "urn:bigdata-project:research-review:1";
  let digest = sha(JSON.stringify({ surfaceId, catalogId, plan, groups }));
  let cursor = 0;

  for (const entry of history) {
    if (entry.review_sha256 !== digest || pending[cursor]?.id !== entry.finding_id || decisions.get(entry.finding_id) === entry.decision) {
      throw new Error("The review history does not match the current plan.");
    }

    decisions.set(entry.finding_id, entry.decision);

    if (entry.decision === "adapt") cursor++;
    digest = sha(JSON.stringify(entry));
  }

  const blocked = findings.some(item => item.level === "block");
  const items = groups.map(([{ id, level, title, detail, evidence }, ...related]) => ({ id, component: "EvidenceReview", level, title, detail, evidence, related, decision: decisions.get(id) }));

  return { digest, ready: !blocked && cursor === pending.length, next: blocked ? undefined : pending[cursor]?.id,
    exploratory: cursor > 0, remaining: pending.length - cursor, messages: [
      { version: "v0.9", createSurface: { surfaceId, catalogId } },
      { version: "v0.9", updateComponents: { surfaceId, components: [
        { id: "root", component: "Column", children: items.map(item => item.id) }, ...items,
      ] } },
    ] };
}
