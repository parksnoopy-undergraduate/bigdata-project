import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import { normalizeQuote, type Bundle, type Source, type StudyPlan } from "./study-paper.js";

export type Finding = {
  id: string; level: "block" | "ask" | "info"; title: string; detail: string;
  evidence?: { source_id: string; quote: string }; field?: string;
};

type Evidence = NonNullable<Finding["evidence"]>;

type Condition = StudyPlan["conditions"][number];

const words = (text: string): string[] => normalizeQuote(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const key = (text: string) => words(text).join(" ");

const labels = [
  ["learning rate", "lr", "학습률"], ["batch size", "batchsize", "배치 크기"],
  ["steps", "step", "num steps", "스텝"], ["epochs", "epoch", "num epochs", "에포크"],
  ["accuracy", "acc", "정확도"], ["error rate", "오류율"], ["seed", "seeds", "시드"],
  ["mean squared error", "mse"], ["alpha", "α"], ["epsilon", "eps", "ε"], ["gamma", "γ"],
];

function aliases(name: string) {
  const normalized = key(name);

  return labels.find(group => group.includes(normalized)) ?? [normalized];
}

function mentions(text: string, names: string[]) {
  const tokens = ` ${key(text)} `;

  return names.some(name => name && tokens.includes(` ${name} `));
}

// Compare decimal significands, not substrings or rounded IEEE-754 conversions.
function numericText(text: string) {
  return normalizeQuote(text).replaceAll("−", "-").replaceAll("\\%", "%").replace(/(\d)x\b/giu, "$1×").replace(/(\d)\s*[×·]\s*10\s*\^\s*/gu, "$1e").replace(/(\d)\s+percent\b/giu, "$1%")
    .replace(/(\d%?)\s*(?:±|\+\s*\/\s*-|\+\s*-)\s*/gu, "$1 ± ")
    .replace(/(\d%?)\s*(?:-|\bto\b)\s*(?=[+-]?\d|\.\d)/giu, "$1 – ");
}

// Keep both ends together: a matching number elsewhere is not a matching interval.
function intervals(text: string) {
  const input = numericText(text), values = numbers(input);

  return values.slice(1).flatMap((right, i) => {
    const left = values[i];
    const op = input.slice(left.index + left.raw.length, right.index).trim();

    return op === "±" || op === "–" ? [`${left.value}${op}${right.value}${left.percent || right.percent ? "%" : ""}`] : [];
  });
}

function numbers(text: string) {
  const normalized = numericText(text);

  return Array.from(normalized.matchAll(/(?<![\w.±+-])([+-]?)(\d{1,3}(?:,\d{3})+|\d+|(?=\.\d))(?:\.(\d+))?(?:[eE]([+-]?\d+))?(\s*%)?(?![\w]|\.\d)/gu), m => {
    const digits = (m[2].replaceAll(",", "") + (m[3] ?? "")).replace(/^0+/u, "");
    const significant = digits.replace(/0+$/u, "");
    const power = Number(m[4] ?? 0) - (m[3]?.length ?? 0) + digits.length - significant.length;

    return { raw: m[0], index: m.index, value: digits ? `${m[1] === "-" ? "-" : ""}${significant}e${power}` : "0", percent: !!m[5], factor: /^\s*×/u.test(normalized.slice(m.index + m[0].length)) };
  });
}

function readings(input: string, name: string) {
  const text = numericText(input);

  return numbers(text).filter(n => {
    const before = text.slice(Math.max(0, n.index - 200), n.index).split(/[,;:](?=\s*\p{L})|[。；]|\.\s+|\band\b/iu).at(-1)!;
    const end = n.index + n.raw.length;
    const after = text.slice(end, end + 200).split(/[,;。；]|\.\s+|\band\b/iu)[0];
    const preceding = before.replace(/\b(?:of|is|was|at|to|for|equals|set|a|an|the)\b/giu, " ");

    return aliases(name).some(label => label && (` ${key(preceding)}`.endsWith(` ${label}`)
      || (!/^\s*[^\s]+\s*[=:]/u.test(after) && `${key(after)} `.startsWith(`${label} `))));
  });
}

type Reading = ReturnType<typeof numbers>[number];

function sameReading(a: Reading, b: Reading) {
  return a.value === b.value && a.percent === b.percent && a.factor === b.factor;
}

// Preserve the order of paired measurements, including lists ending in “respectively”.
// Allow reordering when each shared label moves with its value.
function checkBindings(claim: string, quote: string, stated: Reading[], cited: Reading[], roles: Set<string>) {
  if (stated.length < 2 || cited.length < 2) return;
  const values = cited.filter(n => stated.some(v => sameReading(n, v)));

  if (values.length !== stated.length || !stated.every(v => values.some(n => sameReading(n, v)))) return;
  const keys = words(claim).filter(w => roles.has(w)), order = words(quote).filter(w => roles.has(w));
  const unique = new Set(keys);

  if (keys.length === stated.length && unique.size === keys.length && order.length === keys.length && keys.every(k => order.includes(k))) return stated.every((v, i) => sameReading(v, values[order.indexOf(keys[i])]));

  return stated.every((v, i) => sameReading(v, values[i]));
}

const numeric = z.number().finite();
const scalar = z.union([numeric, z.string(), z.boolean(), z.null()]);

function leaves(value: Condition["value"]): z.infer<typeof scalar>[] {
  const parsed = scalar.safeParse(value);

  if (parsed.success) return [parsed.data];

  return Object.values(value ?? {}).flatMap(leaves);
}

export function verifyStudy(study: StudyPlan, bundle: Bundle | undefined, source: Source): Finding[] {
  const findings: Finding[] = [];
  const blocks = new Map(source.blocks.map(b => [b.id, normalizeQuote(b.text)]));
  const original = bundle?.fidelity === "paper_protocol";
  const code = bundle ? `${bundle.methods}\n${bundle.protocol}`.replace(/#.*$/gmu, "") : "";
  const paper = bundle?.variants.filter(v => v.kind === "paper_protocol") ?? [];

  function add(field: string, reason: string, level: Finding["level"], title: string, detail: string, evidence?: Evidence) {
    findings.push({ id: `${field}.${reason}`, level, title, detail, field, ...(evidence && { evidence }) });
  }

  function cite(field: string, e: Evidence) {
    const text = blocks.get(e.source_id), quote = normalizeQuote(e.quote);

    if (text && quote && text.includes(quote)) return text;
    add(field, "citation", "block", "Quote does not match the source", "The quote was not found in the specified source block.", e);

    return "";
  }

  const identities = study.methods.map(m => [key(m.name), key(m.id)]);
  const metrics = new Set([...study.reported_results.map(r => r.metric), ...(bundle?.metrics.map(m => m.id) ?? [])]);
  const roles = new Set([...identities.flat(), ...Array.from(metrics, key)]);
  const clauses = (text: string) => text.split(/[;；。]|\.\s+|,\s+(?=[a-z])|\b(?:whereas|while|but|and)\b/iu);

  function attributed(text: string, index: number) {
    return mentions(text, identities[index]) || !identities.some(names => mentions(text, names));
  }

  function assess(field: string, evidence: Evidence, assessment: StudyPlan["claims"][number]["assessment"]) {
    if (assessment?.status === "supported") return;
    const detail = assessment ? `DSH (${assessment.status}): ${assessment.reason}` : "No DSH assessment was recorded. Review this statement against the source.";

    add(field, "assessment", "ask", "Review the interpretation of the evidence", detail, evidence);
  }

  study.claims.forEach(({ text, evidence, assessment }, i) => {
    const field = `claims.${i}`, block = cite(field, evidence);

    if (!block) return;
    assess(field, evidence, assessment);
    const quote = normalizeQuote(evidence.quote);

    if (quote === normalizeQuote(text)) return;
    const subjects = identities.filter(names => mentions(text, names));
    const relevant = clauses(block).filter(t => subjects.length !== 1 || mentions(t, subjects[0]) || !identities.some(names => mentions(t, names)));
    const stated = numbers(text), cited = numbers(quote);
    const aligned = checkBindings(text, quote, stated, cited, roles);
    const actual = subjects.length ? relevant.flatMap(numbers) : cited;
    const missing = stated.filter(n => !actual.some(a => sameReading(a, n)));

    if (aligned === false) add(field, "binding", "ask", "Check which value belongs to each result", "The values occur in a different order. Match each value to its method, metric and condition in the quoted list.", evidence);

    if (missing.length) add(field, "numbers", "ask", "Check the numerical evidence for the claim", `Could not verify these values and units in the cited block: ${missing.map(n => n.raw).join(", ")}.`, evidence);

    const supported = new Set(intervals(quote));

    if (intervals(text).some(pair => !supported.has(pair))) add(field, "interval", "ask", "Check the range or uncertainty", "Verify both endpoints or the estimate and its uncertainty together, including units.", evidence);
  });
  study.coverage.evidence.forEach((e, i) => cite(`coverage.evidence.${i}`, e));
  study.coverage.exclusions.forEach((x, i) => cite(`coverage.exclusions.${i}`, x.evidence));

  function condition(c: Condition, field: string, method?: number) {
    const texts = c.evidence.map((e, i) => cite(`${field}.evidence.${i}`, e)).filter(Boolean);
    const e = c.evidence[0];

    if (c.state === "not_applicable") return;

    if (c.state !== "reported" || !texts.length || c.value === null) {
      add(field, "state", "ask", c.state === "conflicting" ? "Conflicting evidence for the condition" : "Insufficient evidence for the condition", `${c.name}: Mark any value you cannot confirm in the source as an adaptation.`, e);

      return;
    }

    const values = leaves(c.value);
    const relevant = texts.flatMap(clauses).filter(t => method === undefined || attributed(t, method));
    const observed = relevant.flatMap(t => readings(t, c.name));

    if (!values.length || !values.every(v => numeric.safeParse(v).success ? observed.some(n => n.value === numbers(String(v))[0].value && !n.percent)
      : relevant.some(t => mentions(t, aliases(c.name)) && mentions(t, [key(String(v))])))) {
      add(field, "attribution", "ask", "Check the value against the condition", `${c.name} = ${JSON.stringify(c.value)}: Verify that this value applies to the same method and condition.`, e);
    } else if (numeric.safeParse(c.value).success && new Set(observed.map(n => n.value)).size > 1) {
      add(field, "conflict", "ask", "Check multiple reported values", `${c.name}: ${observed.map(n => n.raw).join(", ")}. Check what each value applies to and at which stage of the experiment.`, e);
    }

    if (!bundle) return;
    const settings = method === undefined ? [bundle.config, ...paper.map(v => v.parameters)] : [bundle.method_config?.[study.methods[method].id] ?? {}];
    const entries = settings.flatMap(s => Object.entries(s)).filter(([k]) => aliases(c.name).includes(key(k)));

    if (entries.some(([, v]) => !isDeepStrictEqual(v, c.value))) {
      const exact = entries.every(([k, v]) => k === c.name && numeric.safeParse(v).success && numeric.safeParse(c.value).success && v !== c.value);
      add(field, "config", original && exact ? "block" : "ask", "Run settings differ from the reported value", `${c.name}: Reported value: ${JSON.stringify(c.value)}. Run settings: ${JSON.stringify(Object.fromEntries(entries))}. Check the units and the reason for the change.`, e);
    } else if (!entries.length && method !== undefined && !mentions(code, aliases(c.name))) {
      add(field, "implementation", "ask", "Check method-specific settings", `${study.methods[method].name}: Could not determine how ${c.name} is passed to the method.`, e);
    }

    if (method === undefined && aliases(c.name).includes("seed") && values.some(v => numeric.safeParse(v).success && !bundle.seeds.includes(numeric.parse(v)))) {
      add(field, "seeds", "ask", "Run seeds differ from the reported seeds", `Reported value: ${JSON.stringify(c.value)}. Run seeds: ${bundle.seeds.join(", ")}. Distinguish seed values from the number of repetitions.`, e);
    }

    if (method === undefined && c.role === "control" && Object.values(bundle.method_config ?? {}).some(s =>
      Object.entries(s).some(([k, v]) => aliases(c.name).includes(key(k)) && !isDeepStrictEqual(v, c.value)))) {
      add(field, "override", "ask", "Method-specific settings differ from shared controls", `${c.name}: Check whether method-specific settings override the shared controls.`, e);
    }
  }

  study.conditions.forEach((c, i) => condition(c, `conditions.${i}`));
  study.methods.forEach((m, i) => {
    const field = `methods.${i}`, block = cite(field, m.evidence);

    if (block && !mentions(block, identities[i])) add(field, "identity", "ask", "Check the method name", `Check whether the cited block mentions ${m.name} by name or abbreviation.`, m.evidence);
    m.parameters.forEach((c, j) => condition(c, `${field}.parameters.${j}`, i));
  });

  study.reported_results.forEach((r, i) => {
    const field = `reported_results.${i}`, block = cite(field, r.evidence);
    const method = study.methods.findIndex(m => m.id === r.method);

    if (block) assess(field, r.evidence, r.assessment);
    const expected = { ...numbers(String(r.value))[0], percent: /%|percent|퍼센트/iu.test(r.unit), factor: /^(?:x|×|fold)$/iu.test(r.unit) };

    if (method < 0) add(field, "method", "block", "Missing method for a reported result", `${r.method} is not on the comparison list.`, r.evidence);
    else if (!clauses(block).some(t => mentions(t, identities[method])
      && readings(t, r.metric).some(n => sameReading(n, expected)))) {
      add(field, "attribution", "ask", "Check the attribution of the reported result", `${r.method}, ${r.metric} ${r.value}${r.unit}: Check the method, metric, value and unit against the source.`, r.evidence);
    }

    if (study.reported_results.slice(0, i).some(p => p.method === r.method && p.metric === r.metric && p.context === r.context && p.unit === r.unit && p.value !== r.value)) {
      add(field, "conflict", "ask", "Conflicting results under the same conditions", `${r.context}: Multiple values are reported for ${r.metric} with ${r.method}.`, r.evidence);
    }
  });

  for (const b of source.blocks) {
    if (study.coverage.exclusions.some(x => x.evidence.source_id === b.id)) continue;

    const candidate = clauses(b.text).find(t => {
      if (!/\d/u.test(t)) return false;
      const methods = study.methods.filter((_, i) => mentions(t, identities[i]));

      if (!methods.length && study.reported_results.length) return false;

      return Array.from(metrics).some(metric => mentions(t, aliases(metric)) && readings(t, metric).some(n => !study.reported_results.some(r => aliases(metric).includes(key(r.metric))
        && (!methods.length || methods.some(m => m.id === r.method)) && n.value === numbers(String(r.value))[0].value)));
    });

    if (!candidate) continue;
    add("reported_results", "omission", "ask", "A reported result may be missing", "This passage contains a metric and a value. Check whether the result belongs in the comparison.", { source_id: b.id, quote: candidate.trim().slice(0, 400) });
    break;
  }

  if (!bundle) return findings;

  const reserved = ["method", "inputs", "seed", "variant", "method_parameters"].filter(name => Object.hasOwn(bundle.config, name));

  if (reserved.length) {
    add("config", "reserved", "block", "Shared settings would be overwritten",
      `Remove host-owned keys from config: ${reserved.join(", ")}. Put shared values directly in config and per-method values in method_config keyed by method ID. Read both from the flat request, not request['config'].`);
  }

  const directKeys = new Set(Array.from(code.matchAll(/\bmethod_parameters["']\s*\]\s*(?:\[|\.get\()\s*["']([^"']+)["']/gu), m => m[1]));

  for (const [id, settings] of Object.entries(bundle.method_config ?? {})) {
    const field = `method_config.${id}`;

    if (!study.methods.some(m => m.id === id)) add(field, "unknown", "block", "Settings for an unregistered method", `${id} is not on the comparison list.`);
    else if (Object.keys(settings).length && !/\bmethod_parameters\b/u.test(code)) {
      add(field, "unused", "ask", "Check whether the method uses its settings", `${id}: No reference to method_parameters was found in the code. Check whether the settings are passed indirectly.`);
    } else if (directKeys.size && !/\*\*[^\n]*method_parameters/u.test(code)) {
      const absent = Object.keys(settings).filter(k => !directKeys.has(k));

      if (absent.length) add(field, "keys", "ask", "Check method-specific configuration keys", `${id}: No direct references to these keys were found: ${absent.join(", ")}. Check whether the settings are passed indirectly.`);
    }
  }

  if (bundle.reference && !study.methods.some(m => m.id === bundle.reference)) add("reference", "unknown", "block", "Missing reference method", `${bundle.reference} is not on the comparison list.`);

  if (study.missing_parameters.length) add("missing_parameters", "missing", "ask", "Unverified parameters", study.missing_parameters.join("; "));

  if (!original) add("fidelity", "adapted", "info", "Adapted experiment", "Do not assume this experiment follows the exact procedure in the original paper.");
  const stepCount = bundle.config.steps;

  for (const variant of bundle.variants) {
    const steps = variant.parameters.steps ?? stepCount;

    if (!numeric.safeParse(steps).success) continue;

    for (const note of variant.deviations) {
      const stated = note.match(/^\s*([\d,]+)\s+(?:minibatch updates|training steps|optimizer steps|updates)\b/iu);

      if (stated && Number(stated[1].replaceAll(",", "")) !== steps) {
        add(`variants.${variant.id}`, "budget", "block", "Training step count differs from the description", `${variant.id}: The settings specify ${steps} steps, but the change description says ${stated[1]}. Correct the execution plan.`);
        break;
      }
    }
  }

  if (numeric.safeParse(stepCount).success) {
    const literal = Array.from(code.matchAll(/^\s*steps\s*=\s*(\d+)\s*$/gmu)).find(m => Number(m[1]) !== stepCount);

    if (literal) add("config.steps", "literal", "ask", "Check the step count", `The run specifies ${stepCount} steps, but the code contains steps = ${literal[1]}. Check whether both refer to the same training phase.`);

    for (const v of paper) {
      if (numeric.safeParse(v.parameters.steps).success && v.parameters.steps !== stepCount) add(`variants.${v.id}`, "steps", "ask", "Conflicting step counts", `Check which count applies: ${stepCount} steps in the shared settings or ${v.parameters.steps} under the original paper's conditions.`);
    }
  }

  if (original && paper.some(v => v.deviations.length)) add("fidelity", "deviation", "block", "Recorded changes contradict the original procedure label", "Mark experiments with recorded changes as adapted.");

  if (!original && !paper.some(v => v.deviations.length)) add("fidelity", "unspecified", "ask", "Missing adaptation details", "Specify which conditions differ from those in the original paper.");

  if (new Set(bundle.seeds).size !== bundle.seeds.length || bundle.seeds.length < 2) add("seeds", "invalid", "block", "Too few independent seeds", "Specify at least two distinct seeds.");
  else if (bundle.seeds.length < 3) add("seeds", "limited", "info", "Limited repetitions", "It is difficult to estimate variability precisely with only two seeds.");

  if (/\b(?:manual_seed|random\.seed|manual_seed_all)\(\s*\d+\s*\)/u.test(code)) add("seeds", "constant", "ask", "Check calls that set a fixed seed", "Check whether a hardcoded seed overrides the seed for each repetition.");
  const controls = bundle.variants.filter(v => v.kind === "stricter_controls");

  if (!paper.length || !controls.length) add("variants", "missing", "block", "Missing comparison conditions", "Include both the original paper's conditions and the stricter controls.");

  for (const v of controls) {
    if (paper.some(p => isDeepStrictEqual(p.parameters, v.parameters))) add(`variants.${v.id}`, "identical", "ask", "The stricter controls use the same settings", "Check whether the code applies the controls separately.");
    study.stricter_controls.forEach((c, i) => {
      const settings = Object.entries(v.parameters).filter(([k]) => aliases(c.name).includes(key(k)));

      if (settings.some(([, value]) => !isDeepStrictEqual(value, c.value)) || (!settings.length && !mentions(code, aliases(c.name)))) {
        add(`variants.${v.id}.controls.${i}`, "implementation", "ask", "Check that stricter controls take effect", `${c.name} = ${JSON.stringify(c.value)}: Verify that this setting applies in the stricter variant.`);
      }
    });
  }

  return findings;
}