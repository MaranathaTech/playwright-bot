# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
pnpm install                                  # Install all dependencies
pnpm build                                    # Build all packages (Turborepo)
pnpm typecheck                                # Type-check all packages
pnpm test                                     # Run all unit tests
pnpm test:integration                         # Integration tests (core: real Chromium; cli: serve WebSocket)
pnpm dev                                      # Watch mode for all packages

# Single package
pnpm --filter @playwright-ai-bot/core build
pnpm --filter @playwright-ai-bot/core test
pnpm --filter @playwright-ai-bot/core test -- crawler.test.ts      # Single test file
pnpm --filter @playwright-ai-bot/core test -- --watch              # Watch mode
pnpm --filter @playwright-ai-bot/core test -- -t "should visit"    # Single test by name
```

Turborepo task order: `build` depends on `^build` (upstream packages first), `typecheck` depends on `^build`, `test` depends on `build`. Always run `pnpm build` before `pnpm typecheck`.

## Architecture

**Monorepo** (pnpm workspaces + Turborepo) with three packages:

- **`@playwright-ai-bot/core`** (`packages/core/`) — Engine library
- **`playwright-bot`** (`packages/cli/`) — CLI (depends on core)
- **`@playwright-ai-bot/react-panel`** (`packages/react-panel/`) — React dev panel (standalone, connects via WebSocket)

### Core data flow

```
Explorer (orchestrator, EventEmitter)
  │
  ├─ Level 1: Crawler (BFS/DFS) → PageCapture (screenshot + ARIA) → AIProvider.analyzePageElements()
  │
  ├─ Level 2 (after crawl): AIProvider.synthesizeAppModel(page summaries + screenshots)
  │     → planJourneys() (persona/kind/budget/auth filtering) → FlowExplorer per journey
  │     → AIProvider.decideNextAction() loop → Interaction executes actions
  │
  └─ TestWriter → AIProvider.generateTestCode() → .spec.ts files
```

The **Explorer** (`explorer/explorer.ts`) only sequences a run: `withSession()` launches the browser, applies auth, and emits `complete`; `visit()` analyzes one URL with error isolation; the crawl loop feeds links back to the `Crawler`. At `--depth 2` with `explore.personas.enabled` (default) it hands the crawled pages to **`JourneyRunner`** (`explorer/journey-runner.ts`), which builds the app model, plans journeys, and runs each in a **fresh `BrowserContext`** (storage state and login only for non-anonymous personas). With personas disabled, `runScenarioFlows()` runs legacy per-page high-priority flows. Pause/stop state lives in a shared **`RunControl`**, which `FlowExplorer` also checks between steps. Events: `page:*`, `flow:start|complete|error`, `appmodel:start|complete|error`, `progress`, `complete` (typed in `ExplorerEvents`). The Explorer accepts an optional `AIProvider` as a second constructor argument (used by integration tests).

**`FlowExplorer`** (`explorer/flow-explorer.ts`) loop: capture → `decideNextAction` → `Interaction.perform()` → capture again → record a `FlowStep` with `afterUrl`, `observed` (from `explorer/observation.ts`), and `error` if the action failed (never encode failures in `action`). It stops when the model sets `flowComplete` and records its `outcome` (`achieved | rejected_as_expected | blocked | unexpected`; plus `incomplete` and `stopped`) and `evidence`. `success` means `achieved` or `rejected_as_expected`. `finalAriaSnapshot` is the observed end state that test generation must assert against.

**Verification** (`explorer/step-verifier.ts`, `explorer/flow-success.ts`):
- `VisionStepVerifier` runs over `ModelClient` at temperature 0. It sees only the claim and the before/after screenshots and change, never the explorer's reasoning.
- `FlowExplorer` verifies the claimed outcome (the journey's `expectedOutcome`, else the model's evidence) against the final page, and also each step's expectation when `verification.steps` is on. Verifier errors leave a flow unverified, never failed.
- `deriveSuccess(outcome, verdict, minConfidence, kind)` is the only success rule:
  - It is kind-aware. Negative journeys need `rejected_as_expected` and happy journeys need `achieved`; a mismatch sets `suspectedDefect`. Edge journeys and legacy flows accept either outcome.
  - A confident "not met" overrides a successful outcome (`verified: false`). Low-confidence verdicts count as unverified.
- The verifier compares the capture before the last action with the final one. Its claim is `expectedOutcome`, else the objective, never the explorer's evidence. It returns intent (`met`) separately from `exactTextMatches` (checked deterministically when the claim has quoted text) and `observedText`.
- Verifier errors emit `verify:error`.
- `Explorer` takes `deps.verifier` (`null` disables), and `createRuntime` builds it with an optional `verification.ai` client.

**Variants:** `JourneyRunner.runVariants` asks `AIProvider.deriveVariants(flow, max, existing)` for edge/negative variants of each successful happy flow. `acceptVariants` (pure, in `app-model.ts`):
- requires a `change` and drops repeats of existing journeys by normalized name or objective;
- forces the same persona and sets `derivedFrom`;
- keeps start URLs on-site and allowed, independent of trailing slashes;
- caps per journey.

The total number of variants is capped at the plan size, and variants run in a second pass.

**Persona planning** lives in `explorer/app-model.ts` as pure functions (`planJourneys`, `summarizePages`, `selectRepresentativeScreenshots`, `buildJourneyObjective`, `flowFilePath`). Keep decision logic there, not in the runners, so it stays unit-testable. Each journey resolves to exactly one persona (an id match beats a name match). Personas needing auth are dropped when no auth is configured. Journeys rotate through kinds, start URLs must be same-origin, and they must pass the crawl include/exclude rules.

**Expert jury.** `judge/` is pure:
- `Jury` runs judge profiles over `ModelClient` at temperature 0. Profiles are the built-in `qa-lead`, `ux`, `accessibility` and `security`, or custom `{ id, title, focus, appliesTo? }`.
- `appliesTo` skips judges outside their area, falling back to all judges if none apply. A quorum of half the judges asked must respond.
- `aggregateVerdict` averages scores. A critical issue vetoes only if its judge also voted to reject. Issues are de-duplicated by normalized message and capped at 10. `coverage-gap` issues are forced to minor.
- `deliberateAndRevise` is the generic review → revise loop. It keeps the best-scoring version (newest wins ties) and returns `revisionError` / `reviewError` instead of throwing mid-loop.
- `judge/prompts.ts` holds the judge prompt (checklist, grounding rule, issues before score) and the revision prompts, which drop `coverage-gap` issues.

`review/quality-panel.ts` applies the jury:
- **App model:** in `JourneyRunner`, before journeys run. Judges get the same page summaries and screenshots the planner saw.
- **Each generated test:** in the pipeline. A rejected test gets a `NOT ACCEPTED` header, and a vetoed one is also turned into `test.fixme`.

Judge failures never drop output: the result stays unreviewed, and `jury:error` or `GeneratedTest.reviewError` records why.

**Composition root** (`runtime.ts`): `createRuntime(config)` builds one `ModelClient` and derives `provider` (`PromptedAI`), `author` (`TestAuthor`), `panel`, `verifier`, and `runner` from it. `runner` is a `PlaywrightCliRunner`, built only when `execution.enabled`. `panel` is undefined when the jury is disabled, and `jury.ai` gives the judges their own client. The CLI commands always use it. `Explorer` takes `deps.provider` and `deps.panel` (`null` disables the jury) and only calls `createRuntime` for what is missing. Integration tests disable the jury in config unless they test it.

**Test authoring** (`codegen/test-author.ts`): `TestAuthor` is the only place spec code is written (`generate`) or rewritten (`revise` for the jury, `repair` for run failures). `codegen/test-context.ts` `describeTestContext` gives judges and repairers the same evidence. `AIProvider` covers exploration only. `codegen/playwright-code.ts` has `ensurePlaywrightImport` and `markFixme`.

**Run and repair** (`run/`):
- `PlaywrightCliRunner` implements `SpecRunner`. It resolves `workDir` to an absolute path, because Playwright resolves config paths relative to the config file. It writes `*.pwbot-run.ts` specs plus an `.mjs` config to `<outputDir>/.runs/run-*`; the config sets absolute testDir and outputDir, `testMatch`, `globalTimeout`, `retries: 0`, failure screenshots and a JSON reporter file.
- It runs the project's `@playwright/test/cli` with `process.execPath`: no npx, no shell. The env comes from `buildRunEnv`'s allowlist, so no secrets reach model-written code. It runs in its own process group so a timeout kills everything.
- It reads `error-context.md` and the screenshot of each failure into `SpecResult.failurePage` / `failureScreenshot`.
- It throws `SpecRunnerUnavailableError` when Playwright can't run (not installed, no report, can't spawn). The pipeline then writes specs un-run and sets `PersistResult.runError`; it never repairs on infrastructure errors.
- Playwright runs nothing when any spec fails to load, so the runner re-runs the loadable files separately (`SpecResult.loadError`).
- `parsePlaywrightReport` is pure and unit-tested. Interrupted and timed-out results fail, and run-level errors such as the global timeout apply to files that didn't pass.
- `runAndRepair` asks `TestAuthor.repair` for a structured diagnosis:
  - `test_wrong` gets a rewrite, gated by `weakensAssertions`;
  - `flaky` re-runs;
  - `app_wrong` sets `run.suspectedDefect` and quarantines;
  - `env` stops.
- Leftovers become `test.fixme`, or are fully commented out if unloadable. `rerunRevisions` re-runs every jury-changed spec that had been run and reverts failures.
- Both comment headers use `toCommentLines` (`codegen/playwright-code.ts`) so error text can't break out of comments.

**Post-processing** lives in core `codegen/pipeline.ts`: `generateAndPersist(result, author, options)`. Order: generate → run/repair (`options.runner`) → jury review → re-run jury-changed passing specs → write. Dry runs skip everything after generation.
- `TestWriter.generate` runs per source with failure isolation. A source that can't be generated becomes a `GenerationFailure` and is skipped, not fatal.
- Each `GeneratedTest` carries its `origin` source, so tests are never paired with sources by index. File paths are de-duplicated for pages and flows.
- Then come running and repairing (when a runner is set) and jury review (`QualityPanel.reviewTests`), followed by writing files, the manifest (POSIX relative paths) and the report.

The CLI commands (`explore`, `generate-page`, `generate`, `check --fix`, `serve`) only call it, so new post-processing steps (run-and-repair) belong there.

### AI provider layer

Two layers:
- **`ModelClient`** (`ai/model-client.ts`): the only per-backend code. It has one method, `completeText({ prompt, images, maxTokens, json })`. There are two implementations, `clients/anthropic-client.ts` and `clients/openai-client.ts`; Ollama is the OpenAI client with a different base URL and prompt-level JSON. `createModelClient()` uses **dynamic imports**, so only the selected SDK loads.
- **`ai/structured.ts`**: `completeJson(client, { prompt, images, maxTokens, schema, label })` and `completeCode()`. Transport errors retry with backoff. Invalid JSON or schema errors re-prompt immediately with the validation errors appended (3 attempts by default; the delay is injectable for tests).

`PromptedAI` (`ai/prompted-ai.ts`) implements the exploration-only `AIProvider` interface (`analyzePageElements`, `decideNextAction`, `synthesizeAppModel`, `deriveVariants`) by pairing provider-agnostic prompts with Zod schemas over any `ModelClient`. `CompletionRequest.temperature` is passed through to both SDKs. **Do not add new AI capabilities as `AIProvider` methods across backends.** Build them as services over `ModelClient` + `completeJson`.

**Schemas are lenient on purpose** (`ai/provider.ts`). `lenientEnum` normalizes casing and synonyms ("Edge Case" → `edge`, "type" → `fill`). `.catch()` supplies safe defaults, lists default to `[]`, and persona ids are slugified (falling back to the name). Structural problems still fail and trigger a re-prompt. An unknown access level becomes `authenticated`, which is conservative because those personas are skipped without auth. `TestScenario.kind` defaults to `'happy'` so older reports still parse.

**Public API**: `packages/core/src/index.ts` exports only the supported surface:
- configuration, `createRuntime`, `Explorer`, `generateAndPersist`;
- the extension-point interfaces (`ModelClient`, `AIProvider`, `StepVerifier`, `SpecRunner`, `JudgeProfile`);
- result types and schemas, and the manifest/staleness classes.

Internals are imported by relative path inside core. Don't widen the barrel without a reason.

**CLI config**: `packages/cli/src/cli-config.ts` `buildCliConfig(url, options, fileConfig, pinned)` merges flags over the config file only when a flag was actually passed. Commander options have no defaults for config-backed flags, on purpose.

### CLI ↔ React panel communication

The `serve` command starts a WebSocket server (`createServeServer` in `cli/src/commands/serve.ts`). Security matters here, because a client that controls the config could run code through `auth.setupScript`:
- It binds to `127.0.0.1` by default.
- `verifyClient` requires the per-start random token (`?token=`) and a localhost or `--allow-origin` origin.
- `parseStartPayload` (`cli/src/serve-security.ts`) allows only http(s) URLs and an allowlist of exploration and jury settings; `ai`, `auth` and `output` always come from the config file.
- A second `start` while a run is active is rejected, and failures in the async `complete` handler are sent as `error` messages.

The React panel connects and exchanges typed JSON messages. Server emits Explorer events as WS messages (screenshots as base64 strings). Client sends commands: `start`, `pause`, `resume`, `stop`.

## Key conventions

- **ESM-only** — all imports must use `.js` extensions (`import { Foo } from './foo.js'`). Enforced by `verbatimModuleSyntax: true`.
- **No DOM lib in core** — `packages/core/tsconfig.json` only has `ES2022` in `lib`. Use `page.$$eval()` instead of `page.evaluate()` with DOM types. The react-panel tsconfig includes `DOM`.
- **`DeepPartial<T>`** — `defineConfig()` accepts deeply partial config and merges with defaults. Uses `as PlaywrightBotConfig` cast after shallow merge per section; `explore.personas` is merged one level deeper (arrays like `kinds` are replaced, not merged).
- **Provider-agnostic prompts** — Prompt templates in `ai/prompts/` are plain functions returning strings, not tied to any SDK.
- **Locator expressions** — The AI returns selectors as Playwright code strings (`page.getByRole('button', { name: /pay/i }).first()`). `browser/locator-parser.ts` parses these into real `Locator`s without `eval`. It supports the 8 locator methods, string or regex arguments, options, chained locator calls, `filter({...})`, `first()`, `last()` and `nth(n)`, and builds options with a null prototype. Code it can't parse throws `Unsupported locator expression`; only raw CSS, XPath or text selectors fall back to `page.locator()`. Always go through `resolveLocator()` (or `Interaction.perform()`), never `page.locator(aiString)`.
- **AI navigation guard** — `browser/navigation-guard.ts` `checkNavigation()` allows only http(s), same-origin URLs that pass the crawl include/exclude filter (`explorer/url-filter.ts`, shared with the `Crawler` and journey planning). A page can prompt-inject the model, so never let AI output navigate unchecked.
- **Prompt hygiene** — Long ARIA snapshots go through `truncate()` (`util/text.ts`). Prompts ask for example.com emails with unique suffixes, and generated tests build unique values at runtime (`Date.now()`).
- **Locator preference** — AI prompts instruct: `getByRole` > `getByLabel` > `getByText` > `getByTestId` > CSS.
- **Error isolation** — Single page failures don't halt exploration; errors are emitted and the crawler continues.
- **Screenshot resizing** — `sharp` resizes to max 1568px longest edge before sending to AI (token optimization).
- **Config loading** — CLI loads `playwright-bot.config.ts` via `jiti` (TypeScript without precompilation). Falls back silently if no config file found.
- **Buffer ↔ base64** — `Buffer` internally in core, converted to base64 string for WebSocket/JSON serialization.
- **URL normalization** — Crawler strips trailing slashes (except root `/`), hash fragments, and UTM parameters. Note: `new URL('https://example.com').toString()` always produces a trailing slash on root URLs.

## Testing

Vitest. Unit tests in `packages/core/src/__tests__/` (crawler, selector strategy, config merging, manifest, aria diff, app-model planning, schemas, structured output, prompts, locator parser, observation, run control, pipeline, jury, quality panel, runtime, test author, playwright code, navigation guard, journey runner). CLI: `packages/cli/src/__tests__/` (serve security, config building, reporter summaries) and `__tests__/integration/` (real WebSocket server with a stub explorer). Integration tests in `packages/core/src/__tests__/integration/` (excluded from `pnpm test`; run with `pnpm test:integration`) (explorer persona journeys, verification, variants, jury on the app model, locator resolution on a real page, codegen pipeline file I/O with jury review and fake-runner execution, and real `npx playwright test` runs through `PlaywrightCliRunner` against a local server; scratch runs live in `packages/core/.tmp-runs/`, which is gitignored) drive a real headless Chromium against a local `http` server, with a deterministic `FakeProvider` standing in for the AI — Playwright is never mocked, and the AI is faked only at the provider boundary. Requires `npx playwright-core install chromium-headless-shell` (on unsupported distros set `PLAYWRIGHT_HOST_PLATFORM_OVERRIDE=ubuntu24.04-x64`).
