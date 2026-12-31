# Research comparison agent: implementation plan

## Scope and runtime ownership

Use [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) for the agent loop, sessions, model adapters, tool dispatch and cancellation.
Use the project's Leptos CSR frontend and preserve the English task-specific research and comparison design.
The [workspace bridge](../plugins/research/src/web.ts) serves that frontend through DSH's authenticated host and projects DSH-owned sessions into task views.
The project supplies bounded research tools and the existing Python domain core, not a second harness, provider framework or generic persistence engine.
This integration requires a local server, not a static GitHub Pages application.
Browser Pyodide execution and the custom browser agent harness are retired.
Moving the trusted fixtures to native Python is an explicit runtime change, not evidence of browser-Python parity.

The complete research goal remains paper input, evidence extraction, related-study synthesis, normalization, human plan approval, reviewed method implementation, controlled comparison and portable Notebook records.
Replacing the harness does not complete those research features or authorize paid requests, dataset collection, deployment or generated-code execution.
[RESEARCH_PROTOCOL.md](./RESEARCH_PROTOCOL.md) owns the specific research question, candidate studies, approved model identities, costs and unresolved review decisions.
[RELEASE_GATE.md](./RELEASE_GATE.md) separates engineering checks from research readiness.

[WORKFLOW_CONTRACT.md](./WORKFLOW_CONTRACT.md) defines the complete application workflow: supplied papers, evidence proposals, human review, two-axis comparison, hash-bound plan approval, isolated execution, independent replay and safe Notebook exchange. It is the shared implementation contract for the Python domain, DSH services and English workspace. Completing this application path does not manufacture protocol approval, independent human ground truth, model accuracy, faithful paper reproduction or publication evidence.

## Current implementation

- [The research profile](../dsh/profiles/research/package.json) composes the upstream DSH base and Web bundles, the requested free-model plugin, Archify and the local research plugin.
- [Profile configuration](../dsh/profiles/research/cordis.patch.yml) selects the research preset and free-model route. It disables the general-purpose presets, built-in paid routes and model-generated session titles. The study host bounds retries for temporary interruptions.
- [The Leptos frontend](../ui/src/main.rs) retains paper/evidence review, plan approval, execution/replay, profile selection, result tables, rerun code, run logs and Notebook exchange.
- [The native shell](../shell/src/desktop.rs) embeds the compiled Leptos UI and owns DSH startup/shutdown; [WGPU inspection](../shell/src/gpu.rs) discovers adapters without training or CPU fallback.
- [The conversation companion](../plugins/conversation/client.js) selects each agent run in DSH's native conversation screen, embedded in the project frontend or opened separately with the same session ID.
- [Research tools](../plugins/research/src/index.ts) expose registered comparisons, the fixed architecture specification and scoped workflow inspection/proposals. Separate authenticated human actions own review, exact-plan approval and isolated execution.
- [The Python core](../src/bigdata_project/core/) owns comparison contracts, profiles, normalization, evaluation and Notebook construction.
- [Run artifacts](./PERSISTENCE.md) are observed JSON and unexecuted Notebook exports. They are not a completed research journal or a portable approval record.
- [Archify architecture](./architecture/experiment.html) describes the working-tree integration. Its specification is maintained alongside the HTML. It is not a commit-attested source snapshot.

`numeric.sort/v1` compares built-in sorting and insertion sorting on identical integer-list cases.
`text.unique_tokens/v1` compares whitespace splitting and word-token extraction on identical text cases.
`exact_case_fraction/v1` is independently computed from case outputs and references.
Different tokenization results remain visible instead of being normalized into agreement.
These are `engineering_fixture` results, never paper reproductions or real-study scores.

The trusted in-process fixture runner is not a candidate sandbox.
The source assembler checks fixed signatures and syntax only and is not exposed as a tool.
Artifact identities bind stored bytes; another language must verify those bytes rather than independently reconstruct their serialization.
The [research workflow](../src/bigdata_project/research/workflow.py) implements evidence-linked two-axis comparisons and approved registered-task execution; scientific validation against the protocol below remains independent.

## Research artifact requirements

Future research plugins must preserve these records instead of inventing a separate generic agent runtime.

| Record | Required information |
| --- | --- |
| Source | Original-byte identity, source/version, parser identity/version, access time and fulltext/abstract/metadata access level. |
| Evidence | Source identity, page/block/table/cell location, quoted text, verified location and separate semantic-support review. |
| Reported observation | Paper, method, task, dataset/split, metric/version/direction/cutoff/aggregation, original value/unit, conditions and evidence. |
| Normalized observation | Original observation identity, conversion rule, derived value/unit, justification and review state. |
| Related study | DOI/arXiv/version, query/provider/time, selection/exclusion reasons, access level and supported/conflicting/unknown relationships. |
| Plan | Question, profile/metrics, immutable inputs, baseline/methods, code/configuration, controls, missing-information decisions, seeds/repetitions, analysis and budgets. |
| Method draft | Profile identity, fixed-contract implementation, algorithm-to-evidence mapping, limitations and untrusted status until host review. |
| Attempt/result | Input/code/runtime/evaluator identities, approvals, all failures, raw case outputs, declared metrics, coverage, timing scope and justified uncertainty. |
| Approval | Immutable dependency identities, human approver/time and permitted scope, never a model-authored approval field. |

Unknown, not reported, not applicable and conflicting values remain distinguishable.
Changing source bytes or parser versions requires anchor revalidation.
Changing approved inputs, code, evaluator, protocol or other material dependencies invalidates the corresponding approval/result without deleting history.
A model change alone does not invalidate an execution of unchanged code and inputs.
Preserve original artifact bytes and compute their identities rather than independently reserializing values across languages.
Source text, model confidence and fixture PASS claims cannot grant scientific approval or execution authority.

## Research validity plan

The preserved dependency order is P09-A protocol approval → P06 evidence/annotation and comparison validation → P09-B fixed-method pilot with minimum P08 recording/replay → P07 scope review → remaining P07/P08 and authorized publication.
The harness migration is authorized engineering work. It does not resume these research experiments automatically.

### P09-A — Confirm the minimum protocol

Finalize the [research protocol](./RESEARCH_PROTOCOL.md), including evaluation units, papers, access levels, condition roles, record matching, numeric tolerances, metrics, reviewed examples, deferral handling, failure thresholds, development/final splits and analysis.
Review false acceptance, deferral rate and coverage together so a system cannot pass by deferring every comparison.
Record review independence honestly and distinguish corpus size from annotated research units and course-compliance counting.
Unconfirmed reviewers, thresholds or evaluation rules block research-level acceptance.

### P06 — Sources, evidence and comparison decisions

Start with supplied text and reviewed structured proposals. Add text-PDF parsing only with reviewed parser versions, byte preservation, location mapping and explicit size limits. OCR remains outside scope.
Resolve inaccessible sources as unavailable rather than fabricating full text from metadata.
Record actual literature searches, identifiers and selection/exclusion decisions. Add remote lookup only after the supplied-source path is verified.
Separate evidence-location validation from semantic-support review.
Keep reported results separate from controlled retests.

Represent `reported_result` as `comparable`, `not_comparable` or `unknown`, independently of `controlled_retest` as `feasible`, `infeasible` or `unknown`.
Bind each judgment and reason to the question, protocol/ruleset, observations and evidence.
Separate control conditions, treatment variables and explanatory variables from each condition's evidence state.
The protocol determines required corpus, query, qrels, metric, cutoff and aggregation identities.
Version labels alone are neither proof of equality nor grounds to ignore reviewed content equivalence.
Confirmed incompatibility takes precedence over missing information while retaining all reasons.
A required retest is a proposed next action, not evidence of feasibility or execution approval.
Implement scientific semantics once in the Python core. TypeScript validates boundaries and presents the result.

| Reviewed counterexample | Required behavior |
| --- | --- |
| Same dataset name, materially different qrels | Reject direct comparison. Verify common evaluation feasibility separately. |
| Missing qrels/version or another necessary condition | Defer unless another confirmed incompatibility already requires rejection. |
| Different versions with reviewed relevant-content equivalence | Do not reject solely because labels differ. |
| Same metric name, different definition or cutoff | Reject comparison as the same measurement. |
| Approved query-expansion treatment difference | Do not misclassify the intended treatment as a violated control. |
| Different datasets or a task outside the research question | Reject direct comparison. An unsuitable common task is infeasible for that protocol. |
| Conflicting text/table values | Preserve both anchors and request review rather than selecting one silently. |
| Raw-output tampering with an unchanged aggregate score | Fail integrity independently of score agreement. |
| Reviewed new output/protocol revision | Create a new record and approval. Preserve the previous result. |

Construct reviewed annotations and counterexamples before measuring the implementation.
Initial 30–50 records are a workload proposal, not a sufficient sample-size claim.
Include dispersed table/body/footnote evidence, duplicates, omissions, conflicts and unit/cutoff differences.
Keep development and final evaluation data separate, preferably by paper. Do not expose final references through app assets or repair prompts.
Use actual reviewed papers to demonstrate source → proposal → human review → plan approval. Corrected annotations do not count as the model's original extraction accuracy.
Do not rank rejected/deferred reported values, invent missing conditions, infer variance from rounded means, or claim normalization proves comparability.

### P09-B — Fixed-method pilot and independent replay

Follow the protocol's separate free adapted experiment and original-method retest paths.
Verify exact data artifacts, licensing, resources, evaluator and method fidelity before execution.
Do not silently replace the approved dataset, model, method or runtime, fabricate missing author-generated material, or bypass the execution boundary through a fixture tool.
Review any new trusted profile and fixed implementation before adding them to the registry.
Record protocol/plan, corpus/query/qrels, input, code/configuration, runtime/evaluator and raw-output identities together.
Bound and validate the entire artifact dependency graph. Missing, tampered or stale references cannot become official results.

Recompute metrics in a separate process from frozen raw outputs, references, evaluator and configuration, without the original process state, LLM or Notebook display.
Predefine exact/numeric tolerances and timing exclusions. Check case contributions as well as aggregates.
Validate research Notebook format separately from numerical replay.
Do not manufacture generation/repair successes for a fixed-method path.
An engineering fixture rerun does not satisfy this research gate.

### P07 — Review any generated-method expansion

After the pilot review, decide whether generated implementations are needed and record their approved scope.
DSH continues to own the agent loop. Research plugins enforce scientific admission; they do not introduce another harness.
Keep contracts, evaluators, references, final tests and policy outside model editing authority.
M1 requires reviewed public inputs, current per-revision approval and a separately verified candidate boundary. M2 remains disabled until separately authorized and fully verified.
Bound drafts, requests and repair attempts. Stop repeated identical failures and preserve poor outcomes rather than retrying for a preferred score.
Final answers and benchmark scores never enter repair prompts.
This work remains unimplemented; the old candidate Worker and executor have been removed.

### P08 — Research Notebook and portable records

A Notebook is a projection, not a second controller or the sole database.
The full record must cover question, sources/access/search, anchored observations, transformations and judgments, approved plan/budgets, method revisions, every attempt, raw outputs/metrics, justified reported-versus-retested comparison, fidelity/limitations and export manifest.
Distinguish proposed, extracted, reviewed, executed, exploratory, blocked and stale material.
Imports remain untrusted and cannot execute automatically or load active HTML/SVG/JavaScript/widgets/external resources.
Portable bundles must validate paths, bounds, hashes, dependencies, missing assets, source redistribution rights and secrets.
Edits create revisions and stale dependent results; cell reordering cannot relabel old results as current official work.
The current fixture export includes observed markdown plus unexecuted rerun cells only. It does not complete import, bundles, immutable research records or replay.

### Publication and course claims

The selected DSH application requires a local host process. Static-only Pages publishing is no longer a deployment target for it.
Any remote DSH deployment, authentication exposure or distribution of research artifacts requires explicit authorization and new deployment evidence.
Keep uploaded papers, credentials and host-specific details private.
Confirm the applicable course requirements and counting units from local course materials in `criteria/` before claiming scale compliance.
Keep engineering execution, scientific validity, paper fidelity, statistical support and course compliance as separate outcomes.
No schedule or submission deadline is inferred from historical week labels.
