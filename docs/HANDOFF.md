# Implementation handoff

## Status

The requested Leptos migration is integrated: English Leptos CSR pages, a Wry/Tao desktop shell, native DSH lifecycle and native WGPU adapter inspection replace the project Svelte frontend.
The browser workflow and Linux desktop readiness run successfully; scientific release readiness remains **NOT READY** and GPU training is not implemented or verified.
No live-model request, payment or deployment is authorized by this handoff.

## Requested endpoint

Preserve the English task-specific research workspace without replacing it with generic DSH chat: supplied paper/text PDF → evidence proposals → human review → independent comparison judgments → exact-plan human approval → isolated candidate execution → independently scored outputs → durable records → Notebook import/export.
DSH owns agent turns, native conversations and persistence.
The Cargo UI/shell split follows `https://github.com/ParkSnoopy/wireshark-rs`; native training is a separate approved model/data/backend feature, not an implication of changing UI frameworks.

The shared intended interface is `docs/WORKFLOW_CONTRACT.md`. The scientific protocol and existing model/cost permissions remain independent and unchanged.

## Changes present

- Python workflow domain, strict-JSON CLI, text/PDF ingestion, evidence checking, review/comparison history, hash-bound plans and approvals, execution, independent replay, Crossref metadata search and quarantined Notebook import/export are under `src/bigdata_project/research/`.
- `src/bigdata_project/core/execution.py` contains fail-closed Linux Bubblewrap/seccomp execution, bounded resources/output, deterministic standard-library RNG seeding, read-only runtime/device mounts and bounded writable scratch. No host-process fallback is permitted.
- Retrieval profile and fixed BM25 / non-LLM feedback + rank-fusion implementations are in `core/profiles.py`; they are not faithful Word2Passage or Exp4Fuse reproductions.
- The production entry point is `bigdata_project.core.comparison`; callers, console entry point and Notebook snippets use it. The former production module is absent; the historical provenance manifest still records its original name.
- `plugins/research/src/workflow.ts` implements native DSH workflow records, API transitions, optimistic revision handling, bounded frozen-wheel subprocess execution, scoped agent tools, extraction consent and extraction status. Parent mounted `applyWorkflow` in `web.ts` and registered `workspaceTool` in `index.ts`.
- `ui/src/research.rs`, `comparison.rs`, `docs.rs` and `main.rs` implement research, comparisons, same-session DSH conversation, help and native capability inspection. The retired `web/` tree and frontend dependencies have been removed; `ui/` retains local fonts and their licenses. The conversation uses the built-in English DSH locale.
- `shell/build.rs` builds and embeds actual Trunk output using a separate Cargo target directory. `shell/src/desktop.rs` owns a pipe-supervised backend and same-origin webview. Native builds still require the installed workspace, Node.js, uv and platform webview dependencies; this is not a standalone packaged release.
- Python workflow state and Notebook JSON cross the JavaScript boundary as opaque text to preserve numeric representations and content identities. Older object-only DSH workflow snapshots remain readable but cannot be mutated through the new bridge.
- `pypdf>=6,<7` was added using uv. The Python CLI now applies Linux address-space/CPU/core limits and emits only constant allowlisted JSON error diagnostics.

## Consent interface in current source

`GET /api/research/workflow?session=<id>` additionally returns `selected_model`, `extraction_consent` and `extraction`. Authenticated `POST` action `consent` takes `{provider,model,scope:"draft_extraction"}` with the current revision; the host records human actor/time and advances revision. `extract` takes `{source_id}` and requires a matching recorded consent. Agent tools cannot consent, approve or execute.

The Leptos UI resets consent on session or model changes, polls extraction state and opens the matching DSH conversation.
The workflow integration tests exercise consent and scope enforcement without sending upstream model requests.

No actual upstream model inference was authorized or performed during this implementation phase. The clarification about using the current free model for draft extraction was unanswered. Do not grant consent on the user's behalf. Review paid-model routing and privacy safeguards before live verification; a draft-extraction consent must not silently amend scientific protocol or payment permissions.

## Actual verification evidence

- `uv run --locked python -B -m unittest discover -s tests -v` passed **69 tests**, including real candidate execution, stale approvals, independent replay, untrusted imports and bounded writable storage.
- The public Word2Passage PDF at `https://aclanthology.org/2025.findings-acl.434.pdf` was supplied to the browser workflow, parsed into 21 pages and checked against its expected original digest. The retained local input is `.research/workflow-verification/inputs/word2passage.pdf`. Test annotations and engineering retrieval cases are not scientific ground truth.
- `bun run build`, `bun run typecheck`, `bun run lint` and native-shell Clippy with warnings denied passed after the migration fixes.
- `bun run test` passed all four enabled DSH integration/provider-safety cases, including native workflow restoration across restart and registry dispatch. The opt-in browser case was exercised separately below; the live-model case remains skipped.
- `DSH_VERIFY_WEB=1 DSH_VERIFY_PAPER=1 RESEARCH_NATIVE_EXECUTABLE="$PWD/target/debug/bigdata-project" bun test plugins/research/tests/web.test.js` passed with **72 assertions**, actual wildcard socket inspection, authenticated routes, source/review/approval/candidate/replay/archive actions, native GPU API and matching DSH conversations. Chromium reported no uncaught page errors at 1440 and 375 CSS pixels.
- `cargo build -p bigdata-project --locked --jobs 4` passed. A real Wayland Wry window loaded the bundled Leptos assets and returned `Leptos native UI ready` in `--verify-ui` mode. This required locally supplied GTK/WebKit libraries mapped into their usual runtime layout; it is startup evidence, not native interaction coverage or a packaged distribution.
- `--gpu-info` detected a hardware integrated adapter and distinguished the software CPU adapter. It returned `training_verified: false` and `cpu_training_fallback: false`; no GPU computation or training job was run.
- The maintained architecture was finalized with Archify showcase validation, delivery, structural checks and real-browser checks all passing. The resulting HTML describes working-tree architecture, not a commit-attested source snapshot.

## Remaining independent acceptance

1. Native Windows/macOS startup and their candidate-execution boundary are not verified. Python candidate execution currently fails closed outside the supported Linux boundary.
2. GPU training requires a defined model, dataset, native training backend, current human-approved plan and hardware-only execution acceptance. Adapter discovery does not satisfy those conditions.
3. Live-model extraction quality, independent scientific review, dataset licensing, publication, recovery guarantees and complete security auditing remain governed by the research release gates. Do not infer those results from engineering tests.

## Runtime and verification ownership

Browser verification uses a private disposable DSH home and an explicitly test-only provider, then stops its owned server.
Native startup verification creates a real webview and automatically closes it after the Leptos readiness signal.
Platform-library extraction and raw local verification artifacts are ignored development state, not portable package inputs.

The writable-storage regression now runs inside the actual candidate namespace and verifies read-only root/device mounts, denied memory-file creation and aggregate scratch exhaustion at the configured bound.
That evidence supersedes the interrupted worker's earlier unexecuted storage probe, without constituting a complete sandbox security audit.
