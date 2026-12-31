# Run and configure the research harness

## Prerequisites and startup

Use Node.js 24.22.3+ on its supported line or Node.js 26.13.1+, Bun and uv.
Install Rust stable with the `wasm32-unknown-unknown` target and Trunk 0.22.1 (`cargo install trunk --version 0.22.1 --locked`).
The [toolchain file](../rust-toolchain.toml) declares the Rust target and components.
Linux desktop builds require GTK 3, WebKitGTK 4.1, libsoup 3 development libraries and pkg-config, with a working Wayland or X11 display.
Windows desktop builds require WebView2; macOS uses system WebKit.
Only the Linux native startup and browser workflow have been exercised here; other native targets require their own acceptance.
Reviewed Python candidate execution additionally requires a Linux host with working unprivileged Bubblewrap user, mount, PID and network namespaces. The application must reject candidate execution when this boundary is unavailable; it must not fall back to an ordinary host subprocess. Trusted scoring remains outside the candidate namespace.
The root manifests and lockfiles pin the integration. Run all commands from the repository root.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run dev
```

`dev` builds the native training worker, TypeScript plugin and Leptos WASM frontend.
It launches DSH with the `research` profile, project-local `DSH_HOME`, telemetry disabled and Archify update checks disabled.
The research profile always binds `0.0.0.0` (all IPv4 interfaces), on port 9000 by default, and prints an authenticated browser URL. Use that URL rather than removing authentication to open a bare address.
The reproducible `dsh-host-webserver` dependency patch permits the explicit IPv4 wildcard without changing authentication or the browser host/origin fence. For remote access, pass `--trusted-host` with the reachable IP or hostname; `--public-url` can advertise that entrypoint. Restrict access to a trusted network or HTTPS proxy.
Keep its temporary authentication token private. Stop the process with Ctrl+C.

### Native desktop

```sh
bun run desktop
```

The desktop task prepares the same backend, then builds the [Wry/Tao shell](../shell/src/desktop.rs).
Its build script runs Trunk in a separate Cargo target directory and embeds the actual Leptos assets.
`cargo run` also prepares the backend: the desktop build runs a frozen Bun install without lifecycle scripts and compiles the local TypeScript plugin before embedding the UI. Changes to backend source, manifests or the Bun lockfile invalidate that build step. A separate `bun run setup` is not needed to keep workspace links and plugin output current. Backend startup errors remain visible on stderr.
The shell starts an owned DSH process on an ephemeral port, opens its authenticated local origin, and stops the backend when the window closes.
A pipe-owned supervisor also stops DSH if the webview aborts.
No arbitrary-command webview bridge is exposed.
The application still requires the installed project workspace, Node.js and uv; the executable alone is not a standalone distribution.
Pass `--workspace <workspace>` to the built executable when launching from another directory.
The workspace layout follows the UI/shell separation in `https://github.com/ParkSnoopy/wireshark-rs` without wrapping the retired project frontend.

The native-only `--gpu-info` command and authenticated `GET /api/research/gpu` inspect driver adapters through WGPU.
The browser-only server returns 503 for this endpoint unless a native executable is configured by the desktop launcher.
Discrete and integrated hardware adapters are distinguished from software/CPU adapters.
The report explicitly retains `training_verified: false` and `cpu_training_fallback: false`.
Device discovery is not a device-execution or training result; no registered task currently trains a model.

The entrypoint is the project's task-specific workspace, not DSH's stock chat interface.
Select a task profile and choose **Direct comparison · no model** or **Agent workflow**, then start the run.
The first mode dispatches the trusted fixture through DSH's tool registry without inference.
The second queues a fixed task request into DSH's native agent loop using the research preset and configured default model.
Its **Agent conversation** panel mounts DSH's native conversation screen for that exact session, including live messages, tool activity and follow-up input.
The new-tab link opens the same session rather than starting another run.
Use **Stop** to request cancellation. Reloading restores the remembered session without starting another run.
The default model is `deepseek-v4.1-flash-free` on the `milionseek` route through DSH's native OpenAI-compatible adapter.
Set `API_KEY` in the project-root `.env`; DSH loads and resolves it without copying its value into the profile.
The route requests `max` reasoning and declares the provider's documented 198K input limit; output is capped by the 64K model limit. See [provider scope](./PROVIDERS.md#reasoning-and-context).
DSH compaction is enabled at the root composition with an 80% window threshold, 65,536-token headroom and 16% verbatim retention. With a 198,000-token window and no caller output reservation, pressure compaction starts at 132,464 measured surface tokens, leaving room for a 64K response before the hard input limit.
Starting the server and running ordinary verification do not intentionally perform live inference.

## Upstream components and local scope

| Component | Pin and responsibility |
| --- | --- |
| `@deepseek-ai/dsh` | `0.3.0-rc.1`; authenticated host, agent loop, sessions, model calls, cancellation and tool dispatch. |
| `@deepseek-ai/dsh-llm-pi-ai` | `0.3.0-rc.1`, provided by the DSH base bundle; native OpenAI-compatible transport and credential references. |
| `@tt-a1i/archify-dsh` | `1.0.0`; bundled Archify skill and CLI. |
| `@research/comparison` | Local [tools](../plugins/research/src/index.ts) and [workspace bridge](../plugins/research/src/web.ts); task API and DSH session projections. |
| `@research/conversation` | Local [client plugin](../plugins/conversation/client.js); refreshes DSH's session catalog and selects the linked run through the native workspace service. |
| Project frontend | [Leptos workspace](../ui/src/main.rs); research in English, comparisons, native capability inspection, help and exports. |
| Native shell | [Wry/Tao desktop](../shell/src/desktop.rs); embedded WASM assets, owned DSH lifecycle and native WGPU inspection. |
| Python core | Existing [root package](../pyproject.toml); domain contracts, trusted fixtures, evaluation and Notebook construction. |

The [profile manifest](../dsh/profiles/research/package.json) declares bundle loading.
[Profile patches](../dsh/profiles/research/cordis.patch.yml) select the research preset and disable the general-purpose presets, automatic title calls and built-in paid provider routes.
The [research preset](../plugins/research/cordis.patch.yml) supplies its persona, bounded tools and upstream skill support.
The Archify filesystem root resolves the installed package through the profile's package resolver rather than assuming the skill is in the workspace.
Do not add another agent state machine, generic provider adapter or custom session database.
Keep the project frontend as the primary interface.
The authenticated `/agent?session=<session-id>` screen serves DSH's installed frontend with its own assets under `/dsh-static/`, sharing the existing connection and session services.
The project embeds this screen for agent runs rather than implementing another conversation renderer or agent loop.

## Available research actions

| Tool | Accepted input | Output |
| --- | --- | --- |
| `research_compare_fixture` | `numeric.sort/v1` or `text.unique_tokens/v1`. | Actual case outputs and independently computed metrics, plus `.research/runs/<run-id>/result.json` and `result.ipynb`. |
| `research_architecture` | No caller-supplied paths or source. | [Architecture HTML](./architecture/experiment.html) and private validation receipts below `.archify/`. |

The Notebook contains an observed native snapshot in markdown and unexecuted rerun cells.
**Export for Jupyter** additionally embeds the exact built core wheel and checks its recorded SHA-256 before enabling exploratory reruns on Python 3.13+.
Agent task runs permit one comparison for the selected profile, at most two model steps per turn and a two-minute local deadline for the initial workflow.
Explicit follow-up messages use the same session and step ceiling without rerunning an already completed comparison.
The host rejects other profiles and architecture rendering inside a comparison session, independently of model instructions.
The architecture tool finalizes the maintained [typed specification](./architecture/experiment.json) through validation, delivery/provenance and real-browser checks with Chromium sandboxing enabled.
Only relative artifact locations return from the architecture tool; detailed receipts stay local because they include environment paths.
Archify finalizes its original HTML and provenance together below `.archify/`. The tool then copies only the verified HTML bytes into `docs/architecture/`.
The diagram describes the working-tree integration, with planned research work explicitly separate from implemented tools.

Comparison tools accept only registered trusted fixtures; the separate human-approved research workflow also runs reviewed Python methods in the Linux boundary.
The scoped agent tool cannot approve or execute a plan, and no tool accepts arbitrary commands, private file paths or evaluator edits.
See [execution boundaries](./EXECUTION_BOUNDARY.md), [artifact persistence](./PERSISTENCE.md) and [provider scope](./PROVIDERS.md).

## Model traffic controls

The native adapter exposes the single model configured in the [profile patch](../dsh/profiles/research/cordis.patch.yml).
The study host [bounds retries](./EXECUTION_BOUNDARY.md#paper-study-team) for interrupted model requests. Model-generated session titles are disabled.
Model calls preserve DSH-owned serialization and attribution rather than impersonating another client.

Ordinary tests never enable the live-model check.
Live checks require explicit authorization and must stay bounded; do not run catalog-wide tests for discovery.
The free route does not replace the model identities or combined budget approved in [the research protocol](./RESEARCH_PROTOCOL.md).
Paid research admission, durable cost reservations and scientific approvals must be integrated and verified before paid research resumes.

## Verification and local files

```sh
bun run setup
bun run typecheck
bun run lint
bun run test
bun run test:core
bunx playwright install chromium
bun run test:web
```

The registry test mounts actual Cordis/DSH services, runs both native profiles, checks saved snapshots, rejects invalid/cancelled calls and exercises the actual Archify CLI.
The opt-in Web check launches DSH with a disposable home and the maintained research profile on an ephemeral all-interface port.
It checks the actual listening socket, authentication and host fencing, both fixture profiles, session restoration, exports, documentation navigation and desktop/portrait rendering.
A clearly labelled test-only DUMMY adapter exercises the real DSH agent loop, tool dispatch, cancellation, step exhaustion and unsupported model claims without upstream inference.
The native conversation displays the matching task, tool call and streamed follow-up, survives reload, and opens the same history in a separate tab.
The native inference adapter is disabled in that isolated test profile, and authentication URLs are omitted from test output.
It is a local smoke check, not full DSH browser compatibility or accessibility certification.

Keep `dsh/` runtime data, `.research/` results and `.archify/` receipts private and ignored.
Only the profile manifest and patch are maintained under `dsh/`.
Do not publish session data, settings, authentication tokens, uploaded sources, raw logs or host-specific receipts.
The former browser data/configuration schema is not automatically imported into DSH.
The former static-only hosting mode and candidate executor are no longer supported entrypoints.

[The implementation plan](./PLAN.md) owns unfinished research work.
[The release contract](./RELEASE_GATE.md) remains NOT READY for the research product; local harness integration does not complete a scientific experiment.
