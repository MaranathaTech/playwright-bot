# Completeness

Where the project stands. Update this when a feature changes state.

## Built

| Area | Notes |
|------|-------|
| Crawler (BFS/DFS) | URL normalization, include/exclude, dedup. Unit tested |
| Page analysis (depth 1) | Screenshot + ARIA → vision model → elements, scenarios (tagged happy/edge/negative), form flows |
| App model and personas (depth 2) | Product summary, personas, and journeys from all page summaries plus representative screenshots. Unit and integration tested |
| Journey planning | Budget caps, round-robin across kinds, auth-gated persona filtering, same-origin start URLs |
| Journey exploration | Fresh browser context per journey. Step-by-step AI actions run through parsed locator expressions, with observed changes fed back. The model reports the outcome and evidence, and success is derived from it |
| Model transport | `ModelClient` (Anthropic, OpenAI-compatible/Ollama) plus `completeJson` with validation-error re-prompting |
| Expert jury | 4 built-in judges plus custom ones, scoped by `appliesTo`, with a quorum, a grounding rubric, and an optional separate judge model. Reviews and revises the app model (with screenshots) and each test. Vetoed tests become `test.fixme`. Unit and integration tested with scripted judges |
| serve security | Loopback bind, per-start token, Origin check, client config allowlist. Unit and WebSocket integration tested |
| Verification | Independent vision check of journey outcomes (optionally every step); `deriveSuccess` decides success; disputed flows are visible and quarantined in tests |
| Edge variants | One-change edge/negative variants of successful happy journeys, explored in a second pass |
| Run and repair | `PlaywrightCliRunner` + `runAndRepair` + jury-revision re-runs; real-Playwright integration test. Off by default |
| CI | Runs on `master`: build, typecheck, unit tests, then integration tests with Chromium (Node 20 and 22) |
| Codegen pipeline | `generateAndPersist`: unique file paths, manifest, report. Shared by `explore`, `serve` and `generate-page` |
| Test generation | Page tests plus persona/journey flow tests grouped as `flows/<persona>/<kind>-<slug>.spec.ts` |
| AI providers | Anthropic, OpenAI, Ollama (all four `AIProvider` methods) |
| CLI | `explore`, `init`, `generate`, `generate-page`, `check`, `serve` |
| Staleness check | ARIA-diff against manifest baselines, `--fix` regenerates |

## Partially built

| Area | Gap |
|------|-----|
| React dev panel | Shows pages and flows. Does not render the app model, personas, journey kinds or outcomes yet; the WS protocol already sends `appmodel:*`, `flow:error`, and `persona`/`kind`/`outcome` on `flow:complete` |
| Testing | Core: unit and integration. CLI: serve security (unit and integration) only; reporter and other commands untested. react-panel: no tests |

## Not started

| Area | Notes |
|------|-------|
| Auth-aware personas | Separate storage state per persona (e.g. admin vs. member) instead of one shared login |
