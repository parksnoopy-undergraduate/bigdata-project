import { z } from "zod";

export const profiles = {
  "numeric.sort/v1": "Sort numbers",
  "text.unique_tokens/v1": "Extract unique words",
} as const;

export const profileSchema = z.enum(["numeric.sort/v1", "text.unique_tokens/v1"]);

export type ProfileId = z.infer<typeof profileSchema>;

export const taskSchema = z.object({ profile: profileSchema, mode: z.enum(["fixture", "agent"]) }).strict();

export type Task = z.infer<typeof taskSchema>;

const observationSchema = z.object({
  schema_version: z.literal("1"),
  scope: z.literal("engineering_fixture"),
  not_a_paper_reproduction: z.literal(true),
  not_a_sandbox: z.literal(true),
  runtime: z.object({ implementation: z.string(), python: z.string(), backend: z.literal("native_python") }),
  runs: z.array(z.object({
    status: z.literal("succeeded"),
    scope: z.literal("trusted_engineering_fixture_not_paper_reproduction"),
    method_id: z.string(), profile_id: profileSchema, run_id: z.uuid(),
    case_count: z.number().int().positive(),
    metrics: z.object({ "exact_case_fraction/v1": z.number().min(0).max(1) }),
    module_runtime_ns: z.number().int().nonnegative(), timing_scope: z.string(),
    outputs: z.array(z.object({ case_id: z.string(), value: z.union([z.array(z.number()), z.array(z.string())]) })),
  })).length(2),
});

export const comparisonSchema = z.object({
  run_id: z.uuid(),
  result_path: z.string(), notebook_path: z.string(),
  runtime_file: z.string().regex(/^bigdata_project-[a-zA-Z0-9_.-]+\.whl$/),
  runtime_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  observed: observationSchema,
}).refine(value => value.result_path === `.research/runs/${value.run_id}/result.json` &&
  value.notebook_path === `.research/runs/${value.run_id}/result.ipynb`, "Invalid comparison artifact location");

export type Comparison = z.infer<typeof comparisonSchema>;

export const viewSchema = z.object({
  session_id: z.string(), task: taskSchema,
  status: z.enum(["Running", "Completed", "Failed", "Cancelled", "Interrupted", "Blocked", "No comparison"]),
  logs: z.array(z.string()), notes: z.array(z.string()),
  comparison: comparisonSchema.optional(),
});

export type ProjectView = z.infer<typeof viewSchema>;

export function fixtureCode(profile: ProfileId) {
  return `import json\nfrom bigdata_project.core.comparison import run_comparison\nresult = run_comparison(${JSON.stringify(profile)})\nprint(json.dumps(result, indent=2))`;
}
