# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.3.0] - 2026-12-13

### Security
- Generated tests run with an allowlist of environment variables, so model-written code never sees API keys. They run through the project's own Playwright CLI (no `npx` auto-install, no shell), and the whole process group is killed on timeout.
- `serve` binds to `127.0.0.1`, requires a per-start random token, and rejects foreign browser origins. Previously any web page could connect and run code through a client-supplied `auth.setupScript`. Clients may now only set http(s) URLs and an allowlist of exploration and jury settings. New flags: `--host`, `--allow-origin`.
- AI-chosen navigation is limited to same-origin http(s) URLs that pass the crawl include/exclude rules. This blocks `file://`, cloud metadata endpoints, and excluded URLs such as `/logout`.

### Added
- CI runs on `master` (it previously targeted `main` and never ran) and now also runs the integration suites with Chromium installed.
- **Run and repair** (`execution`, `--run-tests`, off by default). The repairer must diagnose each failure (`test_wrong`, `app_wrong`, `flaky`, `env`) with the page and screenshot at failure time. Only test bugs are rewritten, and any rewrite that weakens assertions is rejected. App misbehavior is reported as a suspected app defect. Generated specs run against the site with the project's Playwright. Failures go back to the model with the real error for up to `maxRepairs` rounds, and leftovers are written as `test.fixme` with the last error. The jury reviews only code that has been run, and a jury edit that breaks a passing spec is reverted.
- **Independent verification.** A separate vision check confirms or disputes each journey's claimed outcome against the final page; it sees only the claim and the before/after screenshots. A confident dispute makes the flow unsuccessful, and `verified: false` keeps it visible. Per-step verification is optional. Configure it with `explore.verification` (`enabled`, `steps`, `minConfidence`, `ai`). Tests for disputed flows become `test.fixme`.
- **Edge variants.** Successful happy journeys seed one-change edge/negative variants (empty required field, invalid value, boundary value) that are explored as the same persona (`explore.personas.maxVariantsPerJourney`, default 1).
- **Expert AI jury.** QA lead, UX researcher, accessibility specialist and security engineer judges independently score the inferred test plan and every generated test. Rejected output is revised with their merged feedback (`jury.maxRevisions`). Tests that still fall short are written with a `NOT ACCEPTED` header listing open issues. Configure it with `jury` (`enabled`, `judges` including custom profiles, `minScore`, `vetoOnCritical`, `maxRevisions`, `reviewAppModel`, `reviewTests`). It is enabled by default.
- `createRuntime(config)` composition root (one model client per run) and `TestAuthor`, the single place test code is generated or revised.
- `jury.ai` to give judges a different provider or model than generation.
- Judges only review artifacts in their area (security: inputs; UX: plans and flow tests), work through a checklist, and run at temperature 0. App-model judges see the same element lists and screenshots as the planner.
- Vetoed tests are turned into `test.fixme` in addition to the `NOT ACCEPTED` header.
- `jury:verdict` / `jury:error` Explorer events, jury progress in the CLI, and `test:reviewed` / `jury:verdict` WebSocket messages.
- **Persona-driven exploration (depth 2).** After the crawl, the vision model builds an app model (product summary, personas, and happy / edge / negative journeys for each persona). Each planned journey is then explored as its persona. Configure it with `explore.personas` (`enabled`, `maxPersonas`, `maxJourneysPerPersona`, `kinds`, `maxScreenshots`).
- `AIProvider.synthesizeAppModel()`.
- `ModelClient` transport interface and `createModelClient()`, plus `completeJson()` / `completeCode()` structured-output helpers. These are the extension point for custom backends.
- `generateAndPersist()` in core: one shared pipeline for generating specs, writing files, updating the manifest, and saving the report.
- Flows record an `outcome` (`achieved`, `rejected_as_expected`, `blocked`, `unexpected`, `incomplete`, `stopped`), the model's `evidence`, and the observed final ARIA snapshot. Each step records `afterUrl`, what visibly changed (`observed`), and `error` if the action failed.
- The locator parser supports regex arguments and options, escape sequences, chained locator calls, `filter()`, `first()`, `last()` and `nth()`.
- `serve` forwards `appmodel:*` and `flow:error` events and saves reports.
- Scenarios are tagged `kind: 'happy' | 'edge' | 'negative'`. Reports without the field still parse and default to `happy`.
- Flow tests include persona and journey context. Negative journeys assert error handling instead of success, and per-step expectations feed the generated assertions.
- Persona flow tests are written to `flows/<persona>/<kind>-<journey>.spec.ts`.
- Explorer events `appmodel:start`, `appmodel:complete`, `appmodel:error`, and `flow:error`. The CLI prints the inferred personas. The exploration report includes the app model.
- Integration test suites (`pnpm test:integration`): real Chromium for core, a real WebSocket server for the CLI.
- README documentation for the `generate-page` and `check` commands.

### Changed
- Flow success is journey-kind aware: a negative journey the app accepted, or a happy journey it rejected, is reported as a suspected app defect.
- The verifier compares the page before the last action with the final page, and judges intent separately from exact wording (quoted text is checked deterministically). It reports the text actually shown, and never verifies the explorer's own evidence. New events: `verify:error`, `variants:error`.
- Variants must name their single change, never repeat a planned journey, and are capped in total.
- CLI flags override the config file only when passed. Previously defaults such as `--depth 1` silently replaced config-file values.
- At depth 2, persona journeys replace per-page high-priority flows. Set `explore.personas.enabled: false` for the old behavior.
- Personas that require sign-in are skipped when no auth is configured.
- `Explorer` accepts optional dependencies as a second constructor argument: `{ provider, panel }`.
- `AIProvider` covers exploration only; `generateTestCode` moved to `TestAuthor`. `generateAndPersist` takes a `TestAuthor` and returns generation `failures`. `GeneratedTest` carries its `origin` and any `reviewError`.
- Jury acceptance needs a quorum of half the judges asked, and a critical issue vetoes only when its judge also voted to reject. Assertions on unobserved text are critical. Coverage requests the evidence can't support become minor `coverage-gap` notes that never drive revisions.
- Page tests are grounded in the observed accessibility tree; unexecuted negative and edge scenarios become `test.fixme`.
- The app-model prompt shows per-page scenario ideas, requires a negative journey per form, and forbids irreversible actions. Edge and negative journeys get distinct instructions.
- Dry runs no longer spend jury calls.
- `generate` and `check --fix` use the shared pipeline (manifest, jury, failure isolation).
- Model responses are validated leniently: casing and synonyms are normalized, persona ids are slugified, and missing lists default to empty. Invalid responses are re-prompted with the validation errors instead of being retried blindly.
- The flow explorer is told to pursue only the journey objective and to stop once a negative or edge case is rejected. It receives what each action changed and uses unique example.com test data.
- Flow test generation asserts only on what was observed and uses `test.fixme` when the expected outcome never appeared.
- App-model prompts include element locators and form fields, know whether sign-in is available, and ask for assertable expected outcomes.
- Each persona journey runs in a fresh browser context; only non-anonymous personas get stored auth.
- Journeys whose start URL is excluded by `explore.exclude` / `include` are skipped.
- Unparseable locator code now fails with "Unsupported locator expression" instead of being sent to CSS.
- The CLI `--version` is read from `package.json` instead of a hardcoded string.

### Removed
- Internal helpers are no longer exported from `@playwright-ai-bot/core`, which now exports only the supported surface (configuration, `createRuntime`, `Explorer`, `generateAndPersist`, extension-point interfaces, result types, manifest/staleness classes).
- `ClaudeProvider`, `OpenAIProvider` and `OllamaProvider` classes, replaced by `ModelClient` implementations behind `createProvider()`.

### Fixed
- `--run-tests` failed every test with the default (relative) output directory.
- An interrupted or timed-out run could report tests as passing.
- A quarantined spec that couldn't be loaded aborted the user's whole Playwright suite; it's now commented out.
- `serve` and `generate` ignored `execution.enabled` from the config file.
- One failed test generation no longer aborts the whole batch.
- Valid JSON responses containing a code fence inside a string are no longer truncated.
- An unrecognized flow outcome is re-prompted instead of being recorded as a failure.
- A null or empty judge score is rejected instead of counting as 0, and severities with punctuation ("CRITICAL!") are recognized.
- Judge issue text can no longer break out of the `NOT ACCEPTED` comment header through `\r`, U+2028 or U+2029.
- A judge failure after a revision keeps the best version instead of discarding it.
- A browser context no longer leaks when persona sign-in fails.
- Page specs whose URLs map to the same file name no longer overwrite each other.
- `check --fix` wrote every regenerated entry under one file path.
- A crashed or closed page during a journey no longer aborts the whole run.
- Stopping now takes effect inside a running flow, not only between flows.
- Flow spec files with the same persona, kind and name no longer overwrite each other. Non-ASCII journey names get a fallback file name.
- `generate-page` manifest entries for flow tests pointed at the page's test file.
- Failed flow actions no longer corrupt the recorded action name.
- Depth-2 flow actions always failed. AI-produced locator expressions such as `page.getByRole('button', { name: 'Pay' })` were passed to `page.locator()` as raw selectors. They are now parsed into real locators without `eval`.
- Manifest entries for flow tests now keep their full relative path instead of flattening to `flows/<file>`.
- `pnpm test` failed because the `cli` and `react-panel` packages have no tests yet.

## [0.2.0] - 2026-04-25

### Added
- `generate-page <url>` command for single-page test generation, with `--update`.
- `check [url]` command that compares live ARIA snapshots with stored baselines, with `--fix` to regenerate stale tests.
- `.manifest.json` tracking generated tests, their source URLs, and ARIA snapshots.

## [0.1.1] - 2026-04-25

### Added
- Per-package README and LICENSE included in published npm tarballs.

## [0.1.0] - 2026-04-25

### Added
- Initial release: AI vision-driven crawler and page analysis (depth 1), AI-driven flow exploration (depth 2), Playwright test generation, Anthropic / OpenAI / Ollama providers, CLI (`explore`, `init`, `generate`, `serve`), and React dev panel.
