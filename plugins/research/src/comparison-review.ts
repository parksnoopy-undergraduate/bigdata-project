import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { StudyPlan } from "./study-paper.js";

type Condition = StudyPlan["conditions"][number];

const key = (name: string) => name.trim().toLowerCase().replace(/[ -]+/gu, "_");
const cited = (e: StudyPlan["reported_results"][number]["evidence"]) => !!e?.source_id.trim() && !!e.quote.trim();

const meaningful: z.ZodType<Condition["value"]> = z.lazy(() => z.union([
  z.number(), z.boolean(), z.string().trim().min(1).refine(v => !/^(unknown|not[ _]reported|n\/a|미보고|미확인|불명|-)$/iu.test(v)),
  z.array(meaningful).min(1), z.record(z.string(), meaningful).refine(v => Object.keys(v).length > 0),
]));

const known = (value: Condition["value"]) => meaningful.safeParse(value).success;

export function compareStudies(left: StudyPlan, right: StudyPlan, uncertain = false) {
  const conflicts = new Set<string>(), gaps = new Set<string>(), notes = new Set<string>();
  const retestGaps = new Set<string>();

  if (uncertain) gaps.add("The evidence for the extracted values is uncertain. Exploratory settings do not count as values reported in the paper.");
  const required = new Set(["task", "dataset", "split", "model", "preprocessing", "aggregation", "metric_version", "budget"]);
  const protectedNames = new Set(["task", "corpus", "queries", "qrels", "metric_definition", "cutoff", "aggregation", "direction"]);

  function inspect(plan: StudyPlan, side: string) {
    const controls = new Map<string, Condition[]>();
    const methods = new Set(plan.reported_results.map(r => r.method));
    const relevant = plan.methods.filter(m => methods.has(m.id));
    const results = new Map<string, number>();

    if (!methods.size) gaps.add(`${side}: No results were reported.`);

    if (methods.size !== relevant.length || relevant.some(m => !cited(m.evidence))) gaps.add(`${side}: The source provides insufficient evidence for the methods.`);

    if (plan.missing_parameters.length) {
      gaps.add(`${side}: Some experimental settings are unverified.`);
      retestGaps.add("verify missing experimental settings");
    }

    for (const r of plan.reported_results) {
      if (!cited(r.evidence) || !Number.isFinite(r.value)) gaps.add(`${side}: A result lacks a valid numerical value or supporting source evidence.`);
      const id = JSON.stringify([r.method, r.metric, r.unit, r.context]);

      if (results.has(id) && results.get(id) !== r.value) conflicts.add(`${side}: Reported values for ${r.metric} conflict for ${r.method}. Review the source.`);
      results.set(id, r.value);

      if (/\b(ndcg|map|mrr|recall@|precision@)/iu.test(r.metric)) {
        for (const name of ["corpus", "queries", "qrels", "metric_definition", "cutoff", "aggregation"]) required.add(name);
      }
    }

    for (const c of [...plan.conditions, ...relevant.flatMap(m => m.parameters)]) {
      const name = key(c.name);

      if (c.state === "conflicting") conflicts.add(`${side}: The source contains conflicting evidence for ${name}. Review the evidence.`);

      if (c.role === "treatment" && !required.has(name) && !protectedNames.has(name)) {
        notes.add(`${name}: A difference in a treatment variable alone does not violate the control conditions.`);

        if (c.state !== "reported" || !known(c.value) || !c.evidence.some(cited)) retestGaps.add("verify the treatment variable definitions");
      }

      if (c.role !== "control" && !required.has(name) && !protectedNames.has(name)) continue;

      if (c.role !== "control") gaps.add(`${side}: ${name} has not been confirmed as a control.`);

      if (!controls.has(name)) controls.set(name, []);
      controls.get(name)!.push(c);
    }

    for (const name of controls.keys()) {
      if (!plan.conditions.some(c => key(c.name) === name && c.role === "control")
        && relevant.some(m => !m.parameters.some(c => key(c.name) === name && c.role === "control"))) {
        gaps.add(`${side}: Some methods lack a control value for ${name}.`);
      }
    }

    return controls;
  }

  const a = inspect(left, "Left"), b = inspect(right, "Right");

  for (const [field, label] of [["metric", "Metric"], ["unit", "Unit"], ["context", "Evaluation context"]] as const) {
    const values = (plan: StudyPlan) => new Set(plan.reported_results.map(r => r[field].trim()).filter(known));
    const x = values(left), y = values(right);

    if ([...left.reported_results, ...right.reported_results].some(r => !known(r[field]))) gaps.add(`${label} information is incomplete.`);

    if (x.size && y.size && ![...x].some(v => y.has(v))) conflicts.add(`${label} mismatch: ${[...x].join(", ")} / ${[...y].join(", ")}`);

    if (x.size > 1 || y.size > 1) gaps.add(`${label} varies across results. Select individual results for review.`);
  }

  let taskMismatch = false;

  for (const name of new Set([...required, ...a.keys(), ...b.keys()])) {
    const x = a.get(name) ?? [], y = b.get(name) ?? [];
    const all = [...x, ...y];
    const reported = all.filter(c => c.state === "reported" && known(c.value) && c.evidence.some(cited));

    if (!x.length || !y.length || reported.length !== all.length) gaps.add(`${name}: Cannot verify control values and supporting evidence for both studies.`);

    if (reported.some(c => !isDeepStrictEqual(c.value, reported[0].value))) {
      conflicts.add(`${name}: The reported control values differ.`);

      if (name === "task" && x.length === 1 && y.length === 1) taskMismatch = true;
    }
  }

  const direct = conflicts.size ? "Direct comparison not possible" : gaps.size ? "Direct comparison on hold" : "Candidate for direct comparison — review the sources and verify that evaluation conditions are equivalent";

  if (!conflicts.size && !gaps.size) notes.add("The reported metrics, units, evaluation context and stated controls match. Approval requires a review of the sources.");
  retestGaps.add("review the shared task, data access, implementation and budget");
  const retest = taskMismatch ? "Cannot rerun the experiment with the current tasks — first agree on a common research question." : `Feasibility of a controlled rerun is unverified — ${[...retestGaps].join("; ")}.`;

  return { direct, retest, reasons: [...conflicts, ...gaps, ...notes] };
}
