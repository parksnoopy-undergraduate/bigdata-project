# Release validation contract

## Scope and status

Overall research-product verdict: **NOT READY**.
The current engineering integration uses an English Leptos CSR workspace and Wry/Tao desktop shell, with DSH-owned agent workflows, its native OpenAI-compatible adapter, Archify and bounded local research tools.
The retired custom browser harness, candidate Worker, IndexedDB journal and provider adapters are not current runtime components.
Their historical browser results do not establish DSH behavior or continued research safeguards.
The [plan](./PLAN.md) retains the research acceptance scope, and the [protocol](./RESEARCH_PROTOCOL.md) retains its independent scientific and budget approvals.

`PASS` means the entire named engineering procedure succeeded in its stated scope.
`FAIL` means an executed check contradicted its condition.
`INSUFFICIENT EVIDENCE` means missing, partial, stale or inconclusive evidence and blocks any broader readiness claim.
Record actual commands, pinned dependencies, exit status and observable outcomes. Keep raw logs, credentials, private paths and machine details out of published evidence.
Relevant source, dependency, policy or artifact changes invalidate earlier evidence for that boundary.

## Current engineering evidence

| Gate | Procedure and condition | Observed scope |
| --- | --- | --- |
| D01 — Shared core | `bun run test:core`; trusted profiles, strict JSON, workflow identities, approvals, independent replay, safe imports and candidate resource limits. | 69 native tests passed, including bounded writable storage, network/process denial and cleared environment. These software checks are not paper validation or a complete security audit. |
| D02 — Profile composition | Frozen Bun install, `bun run build`, `bun run typecheck`, `bun run lint`, and `bun run config`. Confirm the research preset and requested plugin bundles, not just composition exit status. | Research plugin and project frontend compile. The authenticated entrypoint displays project task controls, not the generic DSH composer. |
| D03 — Tool dispatch | `bun run test` mounts actual Cordis/DSH services and dispatches both fixture profiles and Archify. Read back JSON and Notebook snapshots; reject unsupported profiles and pre-aborted calls. | Both profiles and the architecture tool passed through the DSH tool registry. Snapshot content matches saved observations. Notebook code cells remain unexecuted. |
| D06 — Authenticated project workspace | `bun run test:web`. Exercise real DSH startup, actual wildcard socket, authentication/host fencing, both task profiles, reload restoration, Notebook export, Docs navigation, and desktop/portrait. Use the test-only DUMMY provider for native agent dispatch, conversation display, streaming follow-up, cancellation, step exhaustion and unsupported claims. | Chromium loaded at 1440 and 375 CSS pixels without uncaught page errors or document overflow. The native DSH screen displayed the matching task, tool call and streamed follow-up, restored its history, and opened the same session separately. Direct and DSH-agent comparisons completed. Cancellation and the step ceiling worked. A model-only claim produced no comparison or export. No upstream inference was sent. |
| D07 — Architecture | `research_architecture`, or its registry integration test, finalizes the maintained specification with Archify showcase validation, delivery/provenance and a real-browser check. | Earlier four-gate evidence predates the provider-label update. The edited diagram has not been re-finalized through all delivery/provenance gates; treat current evidence as insufficient. |
| D08 — Native shell | Build `bigdata-project` with desktop dependencies and run `--verify-ui`; inspect native WGPU capability separately. | Linux desktop readiness returned `Leptos native UI ready` with GTK/WebKit runtime dependencies supplied locally. WASM compilation and desktop startup are separate from hardware execution or training; Windows/macOS native acceptance is unverified. |

The Leptos browser workflow also exercised a real supplied text PDF, evidence review, exact-plan approval, isolated Python execution, retrieval scoring, independent saved-output replay and Notebook text-preserving export/import.
The PDF and test annotations establish software behavior, not semantic extraction accuracy or scientific approval.

These engineering checks do not satisfy the full research release gates below.
A successful manual provider sample is not an end-to-end model-driven research run.
The current Web smoke does not certify Firefox, full accessibility, every upstream DSH control or visual regression against a committed baseline.
The public architecture HTML is checked byte-for-byte against Archify's privately finalized original. Its host-specific receipts remain below the ignored `.archify/` tree.
The project controls and result table remain usable in the checked portrait state; this is not a complete responsive-product audit.
DSH and free-model gateway APIs are external dependencies; availability and limits can change.

## Mandatory research-product gates

All gates below remain **INSUFFICIENT EVIDENCE**.
No live-model paper extraction, original-method retest, adapted scientific pilot or GPU training was performed during the migration.
Approved candidate execution was exercised with engineering inputs and test approvals, not as an authorized research study.

### G01 — Core, profile and method contracts

Build and test the packaged core and every approved research profile through the same trusted evaluator.
Reject unsupported populations, duplicate/missing/extra case IDs, unsafe JSON, wrong output types and undeclared metrics.
Method execution returns case outputs, never authoritative scores.
Existing engineering profiles do not establish retrieval metrics, extraction scoring or scientific comparability.

### G02 — Actual runtime and deployment

Verify the final DSH host process, authenticated browser flow, tools, persistence and artifacts in the intended environment.
Native-Python results must remain labelled native. Browser display is not browser-Python execution.
Any remote deployment requires owner authorization, host/origin/authentication checks and actual deployed observations.
Do not claim static Pages compatibility or deployed readiness from local DSH startup.

### G03 — Scientific approval and candidate execution

M0 accepts only bundled trusted fixtures.
M1 must bind human authorization to exact input/code/profile/evaluator/policy/runtime identities and restrict execution to reviewed public, non-sensitive inputs.
M2 additionally requires explicit bounded-execution authorization and complete network/resource/isolation evidence.
Candidates receive no host credentials, reference answers, evaluator state or authority to edit protected artifacts.
Test stale/missing approvals, evaluator tampering, forged output/score claims, oversized output, timeout, cancellation, cleanup and fresh-attempt recovery at the actual execution boundary.
Native subprocess cancellation is not an operating-system sandbox and cannot satisfy this gate by itself.

### G04 — Source evidence and two-axis comparison

Review and approve the protocol and ground-truth annotations before measurement.
Validate source identities, locations, access levels, semantic support, missingness, conflicts, raw units and transformation lineage.
Judge reported-result comparability separately from controlled-retest feasibility, with protocol/ruleset/evidence-bound reasons.
Cover every counterexample in [the plan](./PLAN.md), including qrels/version uncertainty, reviewed equivalence, cutoff/metric differences, intended treatment variables, incompatible tasks, conflicting values and same-score tampering.
Confirmed incompatibility cannot be hidden by missing conditions. Equal nulls or matching dataset names cannot approve comparison.
Rejected/deferred reported values cannot become rankings or improvement claims.
Demonstrate review and plan approval from actual papers, not transport fixtures.

### G05 — Provider identity, consent and cumulative spending

Keep the protocol's approved research identities and combined budget distinct from general free-model chat.
Do not replace its generation or Decisions API model with the selected free model without approval.
Persist exact request intent and conservative cost reservations before paid dispatch.
Serialize per-project ownership and consume request-bound authorization once.
Unknown delivery or missing price/usage remains unknown and blocks unsafe further dispatch; cancellation is not proof that charging stopped.
Changed dependencies invalidate affected approvals. Model text cannot grant them.
Test malformed responses, rate limits, abort, ambiguous delivery, quote reuse, price units, consent failure and credential leakage.
The retired custom dispatcher's tests do not prove these properties in DSH. Paid research calls remain disabled until they are implemented and verified.

### G06 — Bounded generation, repair and independent scoring

Only approved scope may enable generated methods.
Preserve every draft, hash, approval, attempt, failure and raw output. Bound drafts/requests and stop repeated identical failures.
Use fixed development tests and isolate final answers and scores from repair.
Compare baseline and method on identical approved inputs and metric versions.
Demonstrate repair, exhaustion, cancellation, stale-approval rejection and unknown-outcome recovery through the real DSH integration.
A trusted fixture comparison does not complete this generated-method requirement.

### G07 — Research records, recovery and ownership

Verify authoritative research state and artifact writes, current ownership and atomic transition behavior at the selected DSH extension boundary.
Do not rebuild a parallel generic session system.
Restore completed records without inference or execution. Preserve unknown outcomes for explicit recovery without automatic paid retries.
Test competing tabs/processes, stale owners, missing/tampered artifacts, partial writes, quota/disk failure and interrupted attempts.
Retain observed outputs and recovery export where available. Never fabricate missing records or promise exactly-once external delivery.
The present JSON/Notebook export is not a transactional immutable research journal.

### G08 — Notebook integrity, import and independent replay

Validate standard Notebook format separately from recorded execution and scientific correctness.
Observed values must match stored raw outputs, while unexecuted cells keep null execution counts and empty outputs.
Imports must not execute code or load active HTML/SVG/JavaScript/widgets/external resources.
Validate bundle paths, sizes, hashes, dependencies, source rights and secret exclusion.
Recompute research metrics in a separate process from frozen case outputs, references, evaluator and configuration without the LLM, original memory or Notebook display.
Check case contributions, aggregates and predefined tolerances. Raw-output tampering must fail even if the final score is unchanged.
Revisions preserve history and stale dependent results. A fixed-method pilot cannot invent skipped generation/repair successes.

### G09 — Research validity and course evidence

Use approved real studies, accessible licensed data, a reviewed baseline and another method, declared evaluation units and a precommitted analysis.
Measure extraction correctness/missingness, wrong comparison acceptance, deferral/coverage, review agreement, fidelity, execution failures, requests and cost separately.
Do not count human corrections as the original model's accuracy or engineer annotation thresholds after seeing final results.
Report poor and inconclusive outcomes. Use uncertainty methods justified for the actual independent units and dependence structure.
Keep `engineering_fixture`, `reported_only`, `recomputed`, `adapted_retest` and `faithful_reproduction_attempt` distinct.
Confirm course counting units and scale independently; corpus size alone is not compliance.

### G10 — Full workflow and authorized publication

Exercise input → source evidence → reviewed plan → admitted method → raw outputs → trusted scoring → persisted records → Notebook/replay through the final integration.
Verify keyboard navigation, portrait use, error/recovery states, imports/exports and interruption behavior.
Publish only owner-approved artifacts, with no uploaded private material, credentials or host details.
Passing the fixed-method pilot does not complete the remaining generated-method, Notebook or deployment scope.
Only complete current evidence for every applicable gate can change the research-product verdict to READY.
