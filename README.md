# playwright-bot

AI-powered Playwright test generator. Autonomously explores web UIs using AI vision and generates comprehensive Playwright test suites.

## Features

- **AI-driven exploration** — Uses vision models to understand page layout and interactive elements
- **Multi-provider** — Supports Anthropic Claude, OpenAI GPT-4o, and local Ollama models
- **Two exploration depths** — Level 1 (page analysis) and Level 2 (persona-driven journey exploration)
- **Expert AI jury** — A panel of AI judges (QA lead, UX researcher, accessibility specialist, security engineer) independently scores the test plan and every generated test. Anything below the bar is revised with their feedback, and tests that still fall short are flagged in the file
- **Personas, happy paths & edge cases** — At depth 2 the vision model builds a model of the whole app, infers user personas, and plans happy / edge / negative journeys for each one. Generated tests are grouped by persona
- **Smart selectors** — Generates resilient locators following Playwright best practices (role > label > text > testid)
- **React dev panel** — Real-time visualization of exploration with test preview and editing
- **Configurable** — TypeScript config file, CLI flags, and environment variables

## Quick Start

```bash
# Set your AI provider API key
export ANTHROPIC_API_KEY=sk-ant-...

# Explore a site and generate tests
npx playwright-bot explore https://example.com

# With options
npx playwright-bot explore https://example.com \
  --depth 2 \
  --max-pages 10 \
  --output ./tests/generated \
  --headed
```

## Installation

```bash
# Global install
npm install -g playwright-bot

# Or use directly with npx
npx playwright-bot explore <url>
```

## CLI Commands

### `explore <url>`

Explore a website and generate Playwright tests.

Flags override `playwright-bot.config.ts` only when you pass them; otherwise the config file wins, then the defaults below.

| Flag | Default | Description |
|------|---------|-------------|
| `--depth <1\|2>` | `1` | Exploration depth (2 = persona-driven journeys) |
| `--max-pages <n>` | `20` | Maximum pages to explore |
| `--output <dir>` | `./tests/generated` | Output directory for test files |
| `--provider <name>` | `anthropic` | AI provider (anthropic, openai, ollama) |
| `--model <name>` | Provider default | Override model name |
| `--headed` | `false` | Show browser window |
| `--auth-state <path>` | — | Path to storageState.json |
| `--include <patterns>` | — | URL patterns to include (comma-separated) |
| `--exclude <patterns>` | — | URL patterns to exclude (comma-separated) |
| `--dry-run` | `false` | Explore without writing test files |
| `--run-tests` | `false` | Run each generated test against the site and repair failures (see below) |

### `init`

Scaffold a `playwright-bot.config.ts` configuration file.

### `generate <report>`

Regenerate test files from a previously saved exploration report (`<output>/.reports/report-*.json`, written by `explore` and `serve` when `output.saveReport` is on).

### `generate-page <url>`

Analyze a single URL and generate its test. Accepts `--depth`, `--output`, `--provider`, `--model`, `--headed`, `--auth-state`, `--dry-run`, `--run-tests`, `--config`, plus `--update` to overwrite an existing test file. On a single page, `--depth 2` runs per-page flows for its high-priority scenarios. Persona journeys need a crawl, so use `explore` for those.

### `check [url]`

Compare live ARIA snapshots against the baselines stored in `.manifest.json` and report fresh / stale / missing tests. `--threshold <0-1>` (default `0.9`) sets the similarity cutoff; `--fix` regenerates stale tests.

### `serve`

Start a WebSocket server for the React dev panel.

```bash
npx playwright-bot serve --port 3100
# → Connect the React dev panel with: ws://127.0.0.1:3100/?token=<random token>
```

The server binds to `127.0.0.1` and prints a fresh token on every start. Connections need that token, and browser connections must come from a localhost origin. Use `--allow-origin https://dev.myapp.test` to allow other origins, or `--host 0.0.0.0` on a trusted network only. Clients can only tune exploration settings (depth, page limits, personas, jury). AI provider, auth and output settings always come from your config file.

## Configuration

Create a `playwright-bot.config.ts` in your project root:

```typescript
import { defineConfig } from '@playwright-ai-bot/core';

export default defineConfig({
  baseUrl: 'https://myapp.example.com',
  ai: {
    provider: 'anthropic',
    model: 'claude-sonnet-4-5-20250929',
  },
  explore: {
    depth: 2,
    maxPages: 30,
    strategy: 'bfs',
    exclude: ['/admin.*', '/api.*'],
    personas: {
      enabled: true,              // depth 2 only
      maxPersonas: 3,
      maxJourneysPerPersona: 4,
      kinds: ['happy', 'edge', 'negative'],
      maxScreenshots: 4,          // screenshots sent when building the app model
      maxVariantsPerJourney: 1,   // edge/negative variants derived from each successful happy journey
    },
    verification: {
      enabled: true,              // independent vision check of each journey's outcome
      steps: false,               // also check every step (one extra call per step)
      minConfidence: 0.6,
      // ai: { model: '...' },    // optional separate verifier model
    },
  },
  jury: {
    enabled: true,
    judges: ['qa-lead', 'ux', 'accessibility', 'security'], // or custom { id, title, focus }
    minScore: 7,                // average 0-10 score needed to accept
    vetoOnCritical: true,       // any critical issue rejects
    maxRevisions: 1,            // revision rounds using the jury's feedback
    reviewAppModel: true,
    reviewTests: true,
  },
  execution: {
    enabled: false,             // or --run-tests; executes real actions on the site
    maxRepairs: 2,              // repair rounds per failing test
    timeoutMs: 300_000,
    workers: 1,
  },
  browser: {
    headed: false,
    viewportWidth: 1280,
    viewportHeight: 720,
  },
  auth: {
    storageState: './auth/storageState.json',
  },
  output: {
    dir: './tests/generated',
    saveReport: true,
  },
});
```

## Persona-Driven Exploration (depth 2)

With `--depth 2`, exploration runs in three stages:

1. **Crawl:** each page is screenshotted and analyzed. Scenarios are tagged `happy`, `edge`, or `negative`.
2. **App model:** one vision call over all page summaries plus a few representative screenshots returns a product summary, personas (goals, access level), and journeys for each persona.
3. **Journeys:** each planned journey runs in a fresh browser session. AI-chosen navigation is limited to http(s) URLs on the same origin that pass `explore.include` / `exclude`. Each journey runs step by step, as its persona. After every action the tool records what visibly changed and feeds it back to the model. The model ends the journey with an outcome (`achieved`, `rejected_as_expected`, `blocked`, `unexpected`) and the visible evidence. Journeys are chosen round-robin across kinds, so even a small budget covers edge and negative cases. Journeys that start on URLs excluded by `explore.exclude` are skipped.

4. **Verification:** a separate vision check compares the page right before the last action with the final page. It never sees the explorer's reasoning, and never checks the explorer's own evidence; it checks the planned outcome, or the objective. It judges whether the intended outcome happened (for example, "the input was rejected") separately from exact wording, and quoted text is checked against the page directly. A confident "not met" makes the flow unsuccessful, `verified: false` keeps the disagreement visible, and the text actually shown is passed on for assertions. Set `verification.steps: true` to check every step's expectation too.
   - **The outcome must match the journey kind.** A negative journey has to end with the app rejecting the input, and a happy one has to succeed. A negative journey the app accepted is reported as a **suspected app defect** and its test is written as `test.fixme`, not passed.
5. **Variants:** each happy journey that succeeded seeds up to `maxVariantsPerJourney` edge or negative variants. Each variant names the one recorded step it changes, for example an empty required field or an invalid value, and runs as a second pass. Variants never repeat a planned journey, and the total is capped at the size of the original plan.

Generated flow tests are written to `flows/<persona>/<kind>-<journey>.spec.ts`. Tests for flows the verifier disputed are written as `test.fixme` with the verifier's reason. Assertions are grounded in the observed final page: the generator may only assert on text, roles and URLs that appeared, and it marks a test `test.fixme` when the expected outcome was not observed. Negative journeys assert the error or validation the app shows, not success. The app model is saved in the exploration report.

Personas that need to be signed in (`authenticated` / `admin`) are skipped unless auth is configured (`auth.storageState`, `auth.credentials`, or `auth.setupScript`). Set `explore.personas.enabled: false` to fall back to per-page flows.

Cost scales with personas × journeys × `maxStepsPerFlow`. Tune the budget settings above to control it.

## Expert Jury

Every AI-produced artifact that matters is reviewed by a panel of independent expert judges before it's kept:

| Judge | Looks for |
|-------|-----------|
| `qa-lead` | Coverage across happy, edge and negative paths; concrete, correct assertions; flakiness |
| `ux` | Realistic, distinct personas; journeys matching real user goals; user-visible checks |
| `accessibility` | Role- and label-based locators; keyboard, accessible-name and error-announcement coverage |
| `security` | Auth and authorization negative cases, input validation, safe test data, destructive actions |

Each judge works through a checklist, lists issues by severity, then scores the artifact 0–10 and votes to accept or not. Judges run at temperature 0. A judge is only asked about artifacts in its area: the security judge skips tests that enter no input, and the UX judge skips single-page tests. An artifact is accepted when the average reaches `minScore` and, with `vetoOnCritical`, no judge who voted to reject reported a critical issue. At least half of the judges asked must respond.

Judges treat any assertion on text, a role or a URL that was never observed as a critical defect. Requests for coverage the evidence can't support are recorded as minor `coverage-gap` notes and never drive revisions. Rejected output is revised with the merged feedback for up to `maxRevisions` rounds, and the best-scoring version is kept (the newest wins ties). Plan revisions only change the journeys and personas the issues name.

- **Test plan (app model):** reviewed after it's inferred and before any journey runs, so weak personas or missing negative cases are fixed before browser time is spent.
- **Generated tests:** each spec is reviewed against what was actually observed during exploration. A test still not accepted after revisions is written with a `// playwright-bot jury: NOT ACCEPTED …` header that lists the open issues. If it was vetoed, its tests are also turned into `test.fixme`, so a known-bad test can't fail your CI. Dry runs skip test review.

Add your own experts with `judges: ['qa-lead', { id: 'perf', title: 'Performance engineer', focus: 'slow pages and heavy assets' }]`. To reduce same-model bias, judges can use a different model from generation: `jury: { ai: { provider: 'openai', model: 'gpt-4o' } }`.

**Cost:** each review is one model call per judge, plus one call per revision. Trim `judges`, set `reviewTests: false`, or disable the jury to reduce it. If the judges are unreachable, the run continues with the unreviewed output and a warning.

## Run and Repair (`--run-tests`)

With `execution.enabled` (or `--run-tests`), every generated spec is executed against the site before it's written:

1. All specs run in one Playwright invocation, using a generated config with `baseURL`, your `auth.storageState`, and no retries.
2. Each failing spec goes to the model with the actual error, the page and screenshot at the moment of failure, the previous attempt's error, and what was observed during exploration. The model must first **diagnose** the failure:
   - `test_wrong` gets a fix. Any fix that removes assertions, swaps a content check for a presence check, or adds `test.fixme` is rejected automatically.
   - `flaky` re-runs the spec unchanged.
   - `app_wrong` is never "fixed" to match the app. The spec is quarantined as a **suspected app defect**.
   - `env` stops repairs for that spec.

   Only the repaired specs re-run, for up to `maxRepairs` rounds.
3. Specs that still fail are written as `test.fixme` with the last error. A spec that can't even be loaded is commented out entirely, so it can't abort your suite.
4. The jury then reviews the code that runs. Any spec the jury changed is run again, and if the change broke a passing spec, the passing version is restored.

Requirements: `@playwright/test` must be installed in your project (`npm i -D @playwright/test`) with its browsers installed. playwright-bot runs that project's own CLI with Node directly, never `npx` or a shell. If Playwright can't run at all, the specs are written un-run with a warning instead of being "repaired".

Safety:
- Runs happen in a scratch folder under `<output>/.runs/`, which is removed afterward. Scratch files are named `*.pwbot-run.ts`, so your own Playwright config never picks them up.
- The run is bounded by `timeoutMs`, and the whole process group is killed on timeout.
- Generated specs are model-written code, so they run with only an allowlist of environment variables (PATH, HOME, proxy, `PLAYWRIGHT_*`, …). They never see API keys.
- It's off by default because it performs real actions (sign-ups, form submissions) against the target site, so point it at a staging environment.

## React Dev Panel

Add the dev panel to your React application for real-time exploration visualization:

```tsx
import { PlaywrightBotDevtools } from '@playwright-ai-bot/react-panel';

function App() {
  return (
    <>
      <MyApp />
      {process.env.NODE_ENV === 'development' && (
        <PlaywrightBotDevtools serverUrl="ws://127.0.0.1:3100/?token=<token printed by serve>" />
      )}
    </>
  );
}
```

Start the WebSocket server and paste the URL it prints (including the token) into `serverUrl`:

```bash
npx playwright-bot serve --port 3100
```

## Packages

| Package | Description |
|---------|-------------|
| `@playwright-ai-bot/core` | Engine, AI providers, exploration, code generation |
| `playwright-bot` | CLI interface |
| `@playwright-ai-bot/react-panel` | React dev panel components |

## AI Providers

### Anthropic (default)

Uses Claude with vision for page analysis. Set `ANTHROPIC_API_KEY` environment variable.

### OpenAI

Uses GPT-4o with vision. Set `OPENAI_API_KEY` environment variable.

### Ollama (local)

Uses locally running Ollama with vision-capable models (LLaVA, Llama 3.2 Vision).

```bash
ollama pull llava
npx playwright-bot explore https://example.com --provider ollama --model llava
```

## Development

```bash
# Install dependencies
pnpm install

# Build all packages
pnpm build

# Run type checking
pnpm typecheck

# Run unit tests
pnpm test

# Run integration tests (real headless Chromium; run `npx playwright-core install chromium-headless-shell` once)
pnpm test:integration

# Watch mode
pnpm dev
```

## License

MIT
