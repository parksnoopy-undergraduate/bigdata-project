# Research workflow contract

## Product scope

The English project workspace supports paper ingestion, evidence-linked extraction proposals, human review, comparison decisions, an approved execution plan, bounded reviewed-method execution, independently evaluated raw outputs, durable records, and safe Notebook import/export. DSH owns sessions, conversation, model turns, cancellation and record persistence. Scientific accuracy and paper reproduction require their separate protocol evidence; software completion must not manufacture these claims.

The application accepts supplied text and text PDFs. Scanned PDFs without extractable text are rejected explicitly; OCR is not part of the source contract. Human approval is granted only by an authenticated workspace action. Agent tools cannot grant approvals or execute a proposed implementation without a current human approval.

## HTTP interface

- `GET /api/research/workflow?session=<id>` reads the persisted workflow without inference or execution.
- `POST /api/research/workflow` accepts `{session_id?, revision?, action, payload}`. `create` creates a DSH research session; all other mutations require its exact current integer revision. Conflicts return 409 without mutation. Requests are authenticated by the DSH host.
- Successful requests return `{session_id, revision, state}`. `state` has `schema_version: 1`, `title`, `sources`, `observations`, `reviews`, `comparisons`, `plans`, `attempts`, `searches`, and `imports` arrays. Every record has a stable content-bound `id`; revisions preserve previous records rather than overwriting history.
- Body limits, bounded subprocess output and execution deadlines are enforced before recording success. Errors return `{error}` with an English explanation. No credentials, host paths or final evaluation references are exposed to the model.
- The browser sends no private approval through an agent message. UI actions identify the records being approved; the host supplies the approval actor and time.

## Python domain interface

`bigdata_project.research.workflow.apply_action(state, action, payload)` validates the complete input, returns a new JSON state, and never mutates the supplied state. It handles `source`, `propose`, `review`, `compare`, `plan`, `approve`, `execute`, `replay`, `search`, `import`, and `export`. The `create` action is owned by the server. `export` returns a standard Notebook rather than a state transition. Other operations append records to the appropriate arrays. `execute` runs only a currently approved plan. Search is read-only remote metadata retrieval, never an implicit source or approval.

`python -m bigdata_project.research` reads one bounded strict-JSON envelope from stdin: `{state, action, payload}` and writes one JSON object to stdout: `{state}` or `{notebook}`.
The DSH bridge uses `{encoding:"python-json/v1",state:<original JSON string>,action,payload}` and receives `{state_json:<original JSON string>}` or `{notebook_json:<original JSON string>}`.
These opaque strings preserve Python numeric serialization and record identities across JavaScript; the bridge must not parse and reserialize authoritative bytes.
On invalid data the CLI exits nonzero with a bounded allowlisted diagnostic on stderr and no success object.
The server persists returned state in native DSH plugin records, not in an alternative session database.

Source payload: `{name, media_type, content_base64, access_level, redistribution_allowed}`. Allowed MIME types are `text/plain` and `application/pdf`; access level is `fulltext`, `abstract`, or `metadata`. Preserve original byte digest, parser/version, page text and byte content in the private record. Reject oversized, encrypted, empty-text or malformed documents. Source bytes are omitted from model-facing projections and exports unless explicitly permitted.

Proposal payload: `{source_id, observations:[{method, task, dataset, split, metric, metric_version, direction, cutoff, aggregation, unit, value, conditions, evidence:[{page, quote}]}]}`. `value` is a finite decimal string. `conditions` is a mapping of condition names to `{role, state, value, evidence?}`; roles are `control`, `treatment`, `explanatory`, and states are `known`, `unknown`, `not_reported`, `not_applicable`, `conflicting`. Exact evidence locations are validated against the source's page text. Model proposals remain unreviewed.

Review payload: `{observation_id, decision, note}`; decisions are `accepted` and `rejected`. Host adds actor/time; only a human endpoint may request this operation. Source location validation is not semantic acceptance.

Compare payload: `{left_id, right_id}`. Append both independent judgments (`reported_result`: `comparable|not_comparable|unknown`; `controlled_retest`: `feasible|infeasible|unknown`) with condition-level reasons and dependency IDs. Confirmed incompatibility takes precedence over missing information. Unreviewed evidence cannot grant direct comparability. Preserve normalized values alongside original units and values without silently inferring missing conditions.

Plan payload: `{question, profile, inputs, references, methods, observation_ids, seed, timeout_seconds, memory_mb}`. Profiles are `numeric.sort/v1`, `text.unique_tokens/v1`, and `retrieval.rank/v1`, with genuine user-supplied case inputs and exact matching reference populations. Methods are `{id, kind, implementation}`; kind is `builtin` or `python`. Builtin implementation IDs resolve to the maintained profile implementations; Python implementations define `run(inputs)` and return a list of `{case_id,value}` records. No authoritative score is accepted from a method. At least two methods run on identical inputs. Observation IDs and all input/code/configuration/evaluator identities are bound into plan identity. Explicitly retain the scope of these registered tasks; do not label numeric/text tasks or adapted retrieval as faithful paper reproductions.

For `retrieval.rank/v1`, each input payload is `{query, corpus:[{id,text}]}`; references map query IDs to document-ID/relevance mappings. Outputs are ordered unique document IDs, evaluated with independently computed `ndcg_at_10/v1`. The fixed builtin IDs are `bm25/v1` and `bm25_prf_rrf/v1`; the latter is explicitly an adapted non-LLM query-expansion/rank-fusion method, not Word2Passage or Exp4Fuse. Freeze tokenizer, BM25 parameters, feedback-document/term counts, fusion constant and tie handling in the maintained implementation identity. Validate corpus/document IDs and qrels, population equality, finite nonnegative relevance, bounds and deterministic ordering.

Approve payload: `{plan_id}`. Record exact plan digest, human actor/time and permitted scope. Changing material dependencies creates a new plan and requires new approval. Model identity alone does not invalidate identical executed code.

Execute payload: `{plan_id}`. Append the attempt and raw method outputs, timing scope, trusted metric results, failures, approval and runtime/evaluator identities. Candidate references/evaluator are never mounted into its execution boundary. Preserve failures as attempts. No automatic repair or retry may conceal a failed outcome.

Replay payload: `{attempt_id}`. Independently recompute metrics from frozen outputs, references, evaluator and configuration in a new process, checking all byte identities and per-case contributions. Do not rerun the model or candidate and do not trust the Notebook display or stored aggregate alone.

Import payload: `{notebook_json:<original file text>}` for cross-language transport; Python callers may also supply `{notebook}`.
Export responses include the exact `notebook_json` file text; clients must download that string rather than reserialize the display projection.
Parse a bounded standard Notebook as untrusted data; reject duplicate IDs and malformed records, exclude executable content, active HTML/SVG/JavaScript/widgets/external resources, and do not execute cells.
An imported plan or approval is never an execution authorization.
Imported observations require local source/evidence validation and human review.

## Candidate execution interface

`bigdata_project.core.execution.execute_candidate(source, inputs, *, timeout_seconds=10, memory_mb=256)` returns raw output records or raises an explicit failure. It uses a verified unprivileged OS isolation boundary, no host project/home/credentials/references, no network, read-only interpreter/libraries, bounded CPU/memory/processes/files/output/time and awaited cleanup. Missing isolation fails closed; no host-process fallback exists. Candidate `inputs` are only `{case_id,payload}` records. Trusted scoring occurs outside the boundary.

## DSH integration

A native session stores `plugin:research-workflow/state` records containing `{revision,state_json}`.
The decoded `state` is a read-only UI/tool projection, not a second persisted authority.
Older snapshots lacking the opaque encoding remain readable with `read_only: true`; transitions are rejected without rewriting their records or frozen runtime.
Each transition flushes before returning success.
Optimistic revision checks and native session ownership prevent stale or simultaneous writes.
A per-session mutation lock serializes local transitions; failures cannot turn partial artifacts into official records.

A scoped `research_workspace` tool accepts proposal/inspection operations only, never `review`, `approve`, `execute`, `import` or `create`. The server's `extract` action submits an explicit user-triggered DSH prompt with bounded source text and no reference answers, requires structured evidence proposals, and returns without claiming extraction succeeded until a validated tool result is persisted. The existing native conversation opens the same workflow session. No paid research model is silently replaced by a free chat model and no scientific evaluation is claimed from scripted integration tests.

Extraction requires an explicit authenticated human consent bound to the displayed provider/model identity and draft-extraction scope before any source text is sent. Consent is initially absent; a model cannot grant it. A general draft-extraction consent does not amend the scientific protocol or approve paid requests, ground-truth annotations, execution plans or publication. Without the required consent, manual source/evidence review remains available and the extraction request fails with an actionable policy message.
