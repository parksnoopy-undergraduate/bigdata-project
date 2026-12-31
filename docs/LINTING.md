# Research plugin lint policy

## Installation

[The configuration](../oxlint.config.ts) matches the upstream “Manual local installation” example.
It enables every generic anti-slop rule plus `oxc/no-accumulating-spread` at error severity.
The optional Effect plugin is not enabled because the application does not use Effect.

[The vendored source](../tools/oxlint/anti-slop/) comes from [dmmulroy/anti-slop](https://github.com/dmmulroy/anti-slop), revision `13909c9e07590f5a85d93c62712259fe14a883f7`.
The upstream `src/` tree includes rule implementations, tests, shared helpers, and ESLint Stylistic code.
Both upstream license files remain unchanged beside their code.
The original Stylistic provenance document moved to [docs/vendor/anti-slop-eslint-stylistic.md](./vendor/anti-slop-eslint-stylistic.md).
Paths and development commands in that archived document refer to its upstream source layout.
No rule implementation was modified during installation.

Downloaded revision archive SHA-256: `b0e1716fa52e3e2f9bf96a10a4a994789709b36498c10d35d3a4d4b3f9a5dced`.
The project pins `oxlint` and `@oxlint/plugins` to `1.88.0` together in [package.json](../package.json).
Bun records the workspace installation in the root [bun.lock](../bun.lock).

## Developer checks

Run from the repository root:

```sh
bun install --frozen-lockfile
bun run lint
bun run typecheck
```

The lint task includes the research plugin source, conversation companion and integration tests, followed by workspace rustfmt and Leptos WASM Clippy checks.
It does not lint installed DSH/plugin packages, generated assets or vendored rules.
TypeScript checking remains separate from Oxlint.
The build task does not hide or suppress a failing lint task.
Use the configured linter's scoped `--fix` mode for supported formatting corrections instead of manually rewriting code to satisfy lint.

## Installation baseline

The first lint run inspected 12 files and reported 67 errors:

| Rule | Errors |
| --- | ---: |
| `require-readable-spacing` | 56 |
| `require-safety-comment-for-type-assertion` | 4 |
| `no-runtime-typeof` | 3 |
| `no-unknown-parameters` | 3 |
| `no-unsafe-dictionary-type` | 1 |

These findings prove plugin activation, not lint compliance.
The owner authorized code remediation after this baseline.
That remediation applied to the retired browser application and does not establish the current DSH integration's compliance.
The research plugin uses the same unchanged lint policy after moving its configuration and vendored rules to the root.
The manual configuration and vendored rules remain unchanged. No suppressions were added.

For an update, compare a revision-pinned upstream snapshot against this vendored baseline before preserving or changing local policy.
Update both Oxlint packages together and repeat the project lint and type checks.
