# Research tool execution boundary

## Paper study team

An arXiv abstract link identifies a paper, not evidence. The host captures the requested version's HTML article body or, if unavailable, its PDF before the first model request. It records URL changes in `source_resolved` and binds the study to the full-text URL and content digest. A previous abstract-only capture cannot be resumed or approved; start a new extraction instead.
The researcher must read all captured blocks, check summary claims against the body and cite block IDs rather than URLs. The reviewer must flag a missing body as a conflict. Reading every block establishes coverage of the captured text, not of images or unparseable content.

For an interrupted paper or asset download, the host may request the remaining bytes once from the same pinned HTTPS destination. It requires an unencoded response with a known length, byte ranges and a strong ETag. The resumed response must confirm the same ETag and exact remaining range. Cancellation stops recovery. Incomplete or oversized files cannot enter the study, and asset digest checks still apply.

The [study host](../plugins/research/src/study.ts) assigns roles when the user submits a paper, without exposing general-purpose delegation or a shared writable checkout to the model.
Only the active writer can submit fields: the researcher proposes evidence after reading the full capture, and a separate engineer session receives the frozen study through `paper_context`.
The [reviewer and auditor](../plugins/research/src/study-team.ts) receive isolated, tool-free requests on the selected route.
The reviewer first reads only the captured blocks, then compares that reading with the proposed extraction.
The auditor receives the source, study, code and runtime contract, not the writers' conversations.
The method worker passes shared settings directly in `request`. The host supplies `method`, `inputs`, `variant`, `seed` and `method_parameters`; a top-level `config` key with any of those names blocks approval. Method-specific settings come from `method_config` keyed by the study's method IDs. The worker passes each variant as an object, not a string or a set of merged overrides.
The default study selects one executable comparison rather than reproducing every task in the paper. Each independent role covers all its assigned topics in one request with the full source available. A resumed legacy review with saved topics finishes only the remaining topics. The host resolves a block ID and passage number to a literal excerpt, or verifies a supplied quote against that block. Missing topics or invalid citations prevent acceptance. A pending report cannot enter the approval envelope.
An exact quotation establishes presence, not scientific correctness.

The host limits requests across the study and bounds each independent check by input size, output size and time.
Each independent request has a five-minute idle timer that resets on stream activity and a fifteen-minute absolute ceiling. An invalid completed response gets one correction in a fresh, tool-free session. No partial response is admitted. Tool use, oversized output and cancellation stop the check immediately. Exhausted retries and unresolved contradictions stop planning rather than reverting to self-review.
For temporary model failures, the host owns recovery instead of stacking retries with the provider plugin. It retries the failed writer step or review topic after 2, 4, 8, 16, 32, 64, 128 and 256 seconds, respecting longer provider delays. The ten-minute window begins at the first failure and limits new retries, not a response already in flight. The shared request limit still applies. Cancellation aborts the wait. Authentication failures, depleted quota and invalid requests do not trigger retries. Retrying a response never repeats training or grants approval.
Before checking the full proposal, the host checkpoints the validated draft without freezing it. After a transient review interruption the user may resume at that checkpoint within the remaining request budget. The host checks the source, read coverage and proposal again before reusing a completed report. An incomplete report can never count as a completed check.
For older, unsplit reviews, the host also offers manual recovery when the last peer request matches a known interruption or incomplete-report failure. The original failure stays in the run history. New checks record rejected responses by role and topic in the log without showing model correction instructions as the user's next step.
Large tool results are paged in memory through `paper_context` for the active writer only. A cursor does not grant file access. Source coverage advances only for complete blocks returned by `paper_read`. A legacy evidence recheck stopped by repeated calls to the unavailable `read` tool may be resumed manually with the saved draft and reports. The normal repeated-error limit still applies to the new turn.
Only blocking findings send a proposal back for correction. Advisory findings remain in the human review. The researcher can recheck a blocked proposal and the engineer can correct a conflicting implementation once per revision.
During extraction and implementation, `paper_context` can return one study field, one `bundle.<field>` or the current revision's blocking findings via `pending_review`. Both writers can use `save_only` to stage field edits without starting review, even when all fields are present. Submitting without it checks the complete merged draft. Staging never resets the single correction allowance or expands what a runtime repair may change.
If DSH rejects malformed model-generated tool arguments before dispatch, the writer may submit a smaller replacement within the same retry and request limits. The host never repairs or executes the malformed payload. The progress message omits the rejected arguments.
Changes require another check; an identical resubmission cannot erase a conflict.
Reports are part of `plan.json` and the approval digest. Uncertain findings enter human review alongside deterministic findings; agent agreement cannot clear those checks or authorize execution.
Repairs must pass a new audit and receive fresh user approval. Older plans without the required reviews remain readable but need a new extraction before execution.

GPU initialization, training and evaluation run to the approved workload or explicit cancellation. Neither elapsed time nor process CPU time limits these phases. Approval still binds the code, training settings, variants, seeds and evaluator. Memory, output and isolation controls remain in force. Hardware discovery, data preparation and non-training tools retain their own deadlines.

## Trusted tools and scoped proposals

The research preset exposes three [bounded tools](../plugins/research/src/index.ts):

- `research_compare_fixture` accepts only `numeric.sort/v1` or `text.unique_tokens/v1` and invokes the existing trusted Python comparison.
- `research_architecture` renders only the maintained Archify specification to the fixed architecture output.
- `research_workspace` inspects research metadata and proposes evidence-linked observations, comparisons and plans within an existing workflow session.

The comparison and architecture arguments cannot select arbitrary executables, source code, paths, URLs, evaluators or reference answers.
Workflow proposals can contain method code, but cannot register a source, review evidence, consent to extraction, approve, execute or import.
The preset does not mount general shell, filesystem-editing, web, code-execution or subagent tools.
The general-purpose upstream presets are disabled by the [profile patch](../dsh/profiles/research/cordis.patch.yml).
The project frontend exposes task-specific actions and embeds the native DSH conversation for agent runs.
The conversation uses the same research session and tool restrictions; showing the native interface does not add shell or candidate-execution tools.
Comparison sessions are bound to their selected profile and permit only one comparison tool call.
The native tool implementation rejects another profile, repeat comparison execution and architecture rendering inside these sessions.
Agent turns have a two-step ceiling and a per-response output-token cap.
The initial workflow has a local deadline; sending an explicit follow-up starts another turn in the same session.
These limits are not provider-enforced spending caps or proof that remote processing stops on cancellation.

DSH owns dispatch and its caller cancellation signal.
The plugin uses DSH's local subprocess service with fixed argv/cwd, bounded stdout/stderr, operation deadlines and awaited cleanup.
The subprocess service scrubs credential-shaped environment names by default; the plugin does not pass model credentials to the core or Archify.
The native Python fixture runner evaluates case-level outputs independently from any model statement.

These processes execute trusted bundled code on the host. They are not an untrusted-code sandbox or a hard memory boundary.
Timeout/cancellation does not retroactively erase files already written or prove a remote model stopped processing.
Archify's real-browser validation keeps Chromium sandboxing enabled for user-owned rendering.

## Human-approved candidate execution

The authenticated research API exposes reviewed Python execution separately from agent tools.
It requires a human approval bound to the exact current plan, code, inputs, references and evaluator.
The [candidate executor](../src/bigdata_project/core/execution.py) fails closed without Linux Bubblewrap, seccomp, prlimit and the supported runtime/library layout.
It mounts only the isolated interpreter, standard library and system libraries, clears the environment, isolates namespaces, denies network/process/shared-memory creation and keeps the runtime/root/device mounts read-only.
Writable scratch is a 4 MiB tmpfs; address space, CPU time, file size, descriptors, elapsed time and captured output have independent limits.
The candidate receives cases without references and returns only validated raw outputs; trusted scoring and saved-output replay remain outside its namespace.
The [boundary regressions](../tests/test_execution.py) exercise successful execution, blocked host/network/process access, timeout/output/memory limits, cleared environment, read-only mounts and aggregate scratch exhaustion.
These checks establish the exercised Linux boundary, not a complete security audit or portable isolation on other platforms.

M2 automatic execution remains unavailable.
Do not pass generated code to the native fixture tool, widen its profile arguments, or use a general DSH shell tool as an execution-approval bypass.

Scientific use must additionally satisfy [release gate G03](./RELEASE_GATE.md): explicit human scope, current content-bound authorization, protected evaluators/references, verified isolation, output validation, resource/cancellation limits and adversarial boundary tests.
M1 permits only reviewed public, non-sensitive inputs within its demonstrated boundary.
M2 additionally requires explicit owner authorization and complete exfiltration/isolation evidence.
A successful fixture, Archify rendering or model tool call does not satisfy either mode.
