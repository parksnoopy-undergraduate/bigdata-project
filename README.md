# Paper-driven comparison research

A local application for turning a public paper into an evidence-linked plan and an approved, isolated GPU comparison.  
The input is a public HTTPS HTML full-text URL, without a paper allowlist or predefined method registry.  
The English interface runs in a desktop window or an authenticated local browser session.
See the [interface contract](docs/UI_DESIGN.md) for layout and accessibility requirements.  

## Source-to-experiment flow

```text
Paper URL
    │
    ▼
Capture HTML → SHA-256 fingerprint → passages and logical tables
    │
    ▼
Researcher extracts methods and settings → reviewer checks against the paper
    │
    ▼
Engineer implements frozen study → auditor checks code, controls and scoring
    │
    ▼
Human reviews code, assets, controls, metrics and budget → approves digest
    │
    ▼
Physical CUDA/XPU GPU → every method × protocol variant × seed
    │
    ▼
Save/reload checkpoints → independently score → persist measured comparisons
```

1. **Supply the paper.** Enter an arXiv abstract, HTML or PDF link, or a direct HTTPS full-text URL, and select **Extract plan from paper**. For arXiv, the host preserves the requested version and tries the HTML article first to retain mathematical notation. If the article body is unavailable, it tries the PDF. Extraction stops if neither yields a readable paper.
2. **Extract evidence.** New studies use a [host-managed research team](docs/EXECUTION_BOUNDARY.md#paper-study-team) by default. The reviewer reads the source without seeing the draft first, then checks the extraction. Formulas and definitions must preserve the cited notation. Missing settings stay missing. A separate engineer implements the frozen study and an auditor checks the code. Unresolved uncertainties appear in Review. Contradictions that survive correction stop planning.
3. **Review the plan.** Inspect method coverage, exclusions, original conditions, stricter controls, public assets, both Python modules, evaluation metrics, margins, seeds and training workload. GPU execution has no time limit. Use **Stop** to cancel a run. Exact quotation validation proves textual presence, not correct scientific interpretation.
4. **Approve execution.** Resolve the evidence questions, confirm your review and select **Start GPU experiment with the reviewed plan**. Approval covers the exact source, plan revision, review decisions, implementation and runtime.
5. **Run and compare.** Each method starts from the same checkpoint within each variant and seed. A separate evaluator reloads the resulting checkpoint without the method module or reference answers. Host-owned scoring checks case identities and computes scores from raw predictions.  
6. **Keep the evidence.** Download plans, approvals and completed results. Raw predictions and checkpoints remain in the private run directory. Stopped or interrupted work is not automatically resumed or claimed as complete.  

Method-defining treatments, including different learning rates, must not be mechanically equalized as though every setting were a control.  
Paper-reported observations, proposed adaptations and actual measurements remain separate.  
A completed grid is not a claim of scientific reproduction, and paired bootstrap intervals are exploratory.  
Fewer than five seeds cannot establish equivalence.  

## Run the application

Use Node.js 24.22.3+ on its supported line or Node.js 26.13.1+, Bun, Rust stable, the `wasm32-unknown-unknown` target, Trunk 0.22.1 and uv.  
Linux desktop builds also require GTK 3, WebKitGTK 4.1, libsoup 3 development libraries and pkg-config.  
Generated execution requires Linux, Bubblewrap, `prlimit`, libseccomp and a physical GPU supported by the selected PyTorch backend.  
Install the matching GPU userspace driver independently of the Python wheel.  
Optional project-local runtime libraries can be unpacked under `.research/gpu-runtime/root/`; the worker mounts this tree read-only and binds its shared-library digests to approval.  

From the repository root, choose **one** GPU extra:  

```sh
uv sync --locked --extra xpu
# For a supported CUDA GPU instead: uv sync --locked --extra cuda
bun install --frozen-lockfile --ignore-scripts
bun run setup
cargo run
```

For local browser use, run `bun run dev` and open http://127.0.0.1:9000/ directly. No launch token is needed for direct loopback navigation and same-origin browser requests. This trusts local processes, so use it on a single-user machine.
The profile listens on all IPv4 interfaces. Remote and forwarded requests still require DSH authentication. Keep the printed URL private. Reverse proxies must preserve forwarding headers and must not present proxied traffic as direct loopback traffic.
The desktop executable still needs the project workspace, Python environment and backend dependencies rather than being a standalone distribution.  

Paper extraction requires the configured language-model provider.  
PDF text extraction uses Poppler's `pdftotext` when installed, otherwise the project's `.venv` and locked `pypdf` dependency.
Set `API_KEY` in the repository-root `.env` for `https://100milionseek.top/v1`; DSH loads it through its native credential service.  
The default profile selects `deepseek-v4.1-flash-free` with `max` reasoning. The study host manages retries for active planning requests.
See [provider configuration](docs/PROVIDERS.md) before relying on the requested context window.  
Starting the app does not request extraction or training.  

## Approval, isolation and recovery

Before approval, generated Python is parsed but never executed.  
The system owns source capture, dataset/model discovery, proposed settings and executable implementation; the user supplies the paper URL and reviews the finished proposal.  
Plan and implementation fields are saved incrementally, with incomplete drafts retained and only complete validated submissions becoming approvable. Tool access follows source-reading, planning and implementation stages.  
The team shares a request limit across planning, continuation and repairs. After a temporary interruption the host waits 2, 4, 8, 16, 32, 64, 128 and 256 seconds between attempts. It starts no new retry after ten minutes for that interruption. A longer provider-requested wait takes precedence within that window. **Stop** cancels both the active request and any pending retry. If output is cut short, writers continue from saved fields rather than repeating completed work.

The default plan covers one runnable comparison: a central method and its baseline on the same task, dataset and metric. Other experiments are grouped as cited exclusions. Each independent role checks its topics together. Only blocking findings trigger a correction pass; uncertainties remain visible for human review. Each attempt has a five-minute idle limit and a fifteen-minute total limit. An invalid report gets one correction opportunity. Tool calls, oversized output and human cancellation are not retried. Use **Resume planning** when offered after an interruption. The host revalidates the captured source, draft and completed checks. No retry approves execution.

Historical run dossiers in `docs/runs/`, coursework in `report/` and `criteria/`, and local caches are not tracked or required to run the application.

Results include method-to-method paired differences against an explicit reference method as well as the stricter-control comparison; `method_config` carries the per-method settings that reach the implementation.  
Repeated identical errors from one tool stop planning early; unrelated calls cannot reset that streak, but a success from that tool or a changed diagnostic can.  
The interface exposes model requests, source coverage, activity and provider-reported token usage; missing reports and interrupted requests can leave the token total incomplete, and it is not a billing total.
The research view divides cache reads by prompt tokens (uncached input, reads and writes) only for requests with a DSH cache-read counter. Missing counters are not measured misses. DSH's separate chat summary can display zero when the provider omits this breakdown.
The optional live verification test has its own watchdog; it does not limit interactive planning.
Planning can inspect bounded public resources and fingerprint assets without returning binary datasets to the language model.  
Bubblewrap clears inherited credentials, restricts mounted files and disables networking during generated execution.  
A kernel seccomp filter prohibits launching external executables, including shells.  
Host-owned collection verifies required assets before approval (256 MB per asset, 512 MB total); approved execution uses those verified local bytes without downloading replacements.  

An execution failure can trigger at most two DSH method-repair proposals on the same model route.  
Evidence, assets, evaluator, metric margins, seeds and budgets remain fixed during recovery.  
Every revised implementation returns to review and needs fresh human approval rather than automatically retrying training.  
Missing assets, unsupported kernels and exhausted limits fail explicitly without CPU-training fallback.  

## Components and saved records

| Component | Responsibility |
| --- | --- |
| [Leptos UI](ui/src/study.rs) | Paper input, variable method lists, implementation review, approval and measurements. |
| [Desktop shell](shell/src/desktop.rs) | Owned backend startup, authenticated URL handoff and shutdown. |
| [Application](plugins/research/src/app.ts) and [study host](plugins/research/src/study.ts) | Authenticated routes, DSH tools, immutable revisions and bounded recovery. |
| [Source and contracts](plugins/research/src/study-paper.ts) | Public source acquisition, merged table cells and cited scientific plans. |
| [Execution host](plugins/research/src/study-runtime.ts) | Approval validation, GPU isolation, raw-output scoring and paired analysis. |
| [Fixed Python worker](plugins/research/src/study-runtime.py) | Reviewed PyTorch protocol/method execution and checkpoint replay. |

Runs are stored under `.research/studies/<session-id>/`, with captured source, `run.json`, and versioned `revision-<n>/` implementation, approval and execution artifacts.  
The pre-existing DoRA-specific worker and `.research/experiments/` records are retained separately and are not the active paper-app entrypoint.  
Keep `.research/` and DSH runtime data private and out of version control.  

## Verification and current limits

```sh
bun run test
bun run test:web
STUDY_VERIFY_GPU=1 node --test plugins/research/tests/study.mjs
STUDY_VERIFY_LIVE=1 node --test --test-name-pattern='fresh OpenUnlearn' plugins/research/tests/study.mjs
```

The GPU check uses explicitly synthetic software-fixture data, three methods, two variants and two seeds to test real updates and independent checkpoint replay.  
It is not an OpenUnlearn implementation or scientific result.  
The live check submits a fresh OpenUnlearn URL through the real application and stops at review rather than granting execution approval.  
Only after explicit authorization, add `STUDY_VERIFY_EXECUTE=1` to that live command to approve the exact prepared plan and test GPU execution. GPU runs have no time limit; review the planned workload before starting. Runtime repairs still require fresh approval.
Startup and browser display fixtures test authentication, reload, eight-method rendering and portrait/tablet/desktop layout without making scientific claims.  

The current worker supports PyTorch model-state experiments and host scoring for classification accuracy, mean squared error and membership TPR at FPR ≤ 0.01.  
PDF text extraction cannot reliably preserve mathematical layout or table columns. Scanned or image-only PDFs, arbitrary evaluation metrics and non-PyTorch execution are not supported on this path.
Unsupported studies must fail or be explicitly labeled adaptations rather than silently becoming toy experiments.  
Windows/macOS isolated execution and CUDA device acceptance require separate verification.  
See the [build/runtime guide](docs/HARNESS.md) for retained infrastructure and the [provider boundary](docs/PROVIDERS.md) for traffic controls.  

