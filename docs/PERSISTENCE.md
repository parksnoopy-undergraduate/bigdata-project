# Sessions and research artifacts

DSH owns sessions and model/tool history.
The project frontend remembers only the latest DSH session ID per task profile in localStorage.
The [workspace bridge](../plugins/research/src/web.ts) derives status, agent notes, tool logs and observed comparisons from those sessions.
Fixed task metadata and direct-fixture completions use DSH's typed plugin records, not a second session store.
Its local runtime data lives under the ignored `dsh/` tree.
The project does not maintain a second session reducer, IndexedDB journal, lease implementation or generic request dispatcher.

## Current fixture exports

The [fixture tool](../plugins/research/src/index.ts) creates a fresh `.research/runs/<run-id>/` directory and invokes the trusted native comparison with fixed arguments.
The core writes `result.json` and `result.ipynb` from the same observed result.
The returned tool value includes the run ID, relative artifact paths and observed JSON.
Each run preserves its built core wheel, records its filename and SHA-256, and executes that wheel in isolated Python through uv rather than importing the mutable checkout.
Portable Jupyter exports embed those preserved runtime bytes, so a later frontend rebuild does not replace an earlier run's runtime.
The integration test reads the files back and compares the Notebook snapshot and returned observation with the JSON result.

Notebook observations are markdown snapshots of the native run.
Its code cells are unexecuted rerun instructions: null execution counts and empty outputs.
Opening or importing the file does not represent those cells as already executed.
The Jupyter export embeds that exact wheel and verifies its hash before exploratory reruns.
Exports fail explicitly if saved observations or runtime bytes no longer match the session.
An interrupted session is displayed as interrupted, not automatically resumed or inferred successful.

These files are local exports, not a transactional immutable research journal, an approved study manifest or a complete portable project bundle.
A failed/cancelled attempt can leave a partial directory. Only a completed successful tool result is a successful dispatch.
Do not infer success from an artifact filename or recover an attempt by silently rerunning it.
Disk failure can interrupt either export; current fixtures make no paid requests.
Keep artifacts private and outside published documentation or source assets.

## Research workflow records

The [workflow bridge](../plugins/research/src/workflow.ts) appends native `plugin:research-workflow/state` records with a revision and an opaque Python JSON string.
It derives the HTTP/tool state projection from those bytes without persisting a duplicate object.
The frozen wheel and revision checks bind each transition to its original runtime and current native session.
Preserving the JSON string prevents JavaScript from changing integral floating-point values and invalidating content-bound record IDs.
Notebook download and import also preserve original JSON text; imported approvals never authorize execution.
Older object-only snapshots are readable but cannot be mutated through the new bridge; their bytes and frozen runtimes are not automatically repaired or replaced.

## Scientific recovery requirements

Extend the appropriate DSH data/session boundary rather than rebuilding generic persistence.
Implement the requirements in [PLAN.md](./PLAN.md) and [release gate G07](./RELEASE_GATE.md) before claiming scientific resume, immutable approval history or paid-request recovery.
Those requirements include exact dependency identities, stale-result detection, atomic authoritative transitions, concurrent ownership, explicit unknown-outcome resolution and missing-artifact reporting.
DSH session history alone is not evidence that these project-specific safeguards exist.
The earlier browser store and its historical test results are retired and do not satisfy the new boundary.
