# Model providers and request scope

## Selected integration

The [research profile](../dsh/profiles/research/cordis.patch.yml) configures DSH's native `@deepseek-ai/dsh-llm-pi-ai` adapter, pinned with DSH at `0.3.0-rc.1`.
DSH owns model calls and adapter registration. The project has no replacement provider adapter or inference loop.
The selected route is `milionseek` / `deepseek-v4.1-flash-free` at `https://100milionseek.top/v1` using the `openai-completions` protocol.
The provider is a third-party service, not DeepSeek or OpenAI.

Set `API_KEY` in the repository-root `.env` before starting the application.
DSH's launcher reads that file and its credential service resolves the `apiKeyEnv: API_KEY` reference per request; the profile contains no key value or custom authorization header.
Credentials saved in DSH take precedence over inherited environment values, which take precedence over the project `.env`.
The adapter owns request serialization, attribution and User-Agent; the project does not replace them with another client's identity.
Keep `.env`, DSH runtime data, authentication URLs, session contents and raw provider logs private and out of version control.

## Reasoning and context

The route requests `max` reasoning and declares only `max`, with no lower-effort fallback.
These settings are requests to the gateway, not independent verification of the upstream model's reasoning implementation.
The DSH context-window declaration is 198,000 tokens, matching the [provider's documented](https://100milionseek.top/docs) input limit; the configured model output capability is 64,000 tokens.
DSH automatically compacts the session surface before that input limit is reached: the 65,536-token headroom and 80% threshold resolve to a 132,464-token trigger with the 198K window, retaining the newest 16% of the conversation verbatim.
The bounded paper-extraction flow is not a long-context benchmark.

## Explicit inference only

[Profile configuration](../dsh/profiles/research/cordis.patch.yml) enables bounded model retries, disables session-title LLM calls, general-purpose presets and the built-in direct paid routes.
The selected adapter exposes only the configured free model and has no fallback chain.
Starting the application or running ordinary tests does not request extraction or training.
Submitting a paper URL starts the [research team](./EXECUTION_BOUNDARY.md#paper-study-team), including separate model calls for an independent reading, extraction review and implementation audit.
These calls use the selected route and count toward the same planning limit and usage totals as the writers.
Review and approve the validated plan separately before training.

Provider availability, account allowance and parameter acceptance must be checked from actual responses rather than inferred from a model listing or the word free.
Keep verification small and distinguish remote inference, fixture-driven protocol tests and measured native training.

## Research approval is independent

[The research protocol](./RESEARCH_PROTOCOL.md#approved-models-and-spending-limits) names specific generation and judgment models and a single combined research budget.
Selecting a free chat model does not authorize substituting it for those identities or treating a judgment-model Decisions API as chat completions.
The earlier private-file metadata preflight observed missing fixed request prices and sent no paid inference. That historical observation is not current DSH admission logic.

The former durable request-intent, reservation and unknown-outcome implementation has been retired with the custom harness.
DSH sessions and plugin statistics must not be represented as a verified replacement for the protocol's scientific approval and cumulative spending gate.
Before paid research can resume, implement and verify the DSH-side admission seam required by [release gate G05](./RELEASE_GATE.md).
It must preserve exact identity, consent, durable intent, conservative reservations, unresolved outcomes, current ownership and secret exclusion without introducing another generic harness.
Until then, do not configure or execute paid research calls through this profile.
