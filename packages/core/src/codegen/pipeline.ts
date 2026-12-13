import { mkdir, writeFile } from 'fs/promises';
import { join, relative, sep } from 'path';
import type { PageAnalysis, UserFlow } from '../ai/provider.js';
import type { ExplorationResult } from '../explorer/explorer.js';
import { TestWriter } from './test-writer.js';
import type { GeneratedTest, GenerationFailure } from './test-writer.js';
import type { TestAuthor } from './test-author.js';
import { ManifestManager } from './manifest.js';
import type { ManifestEntry } from './manifest.js';
import { urlToFilename } from './selector-strategy.js';
import type { QualityPanel } from '../review/quality-panel.js';
import type { SpecRunner } from '../run/spec-runner.js';
import { SpecRunnerUnavailableError } from '../run/spec-runner.js';
import { rerunRevisions, runAndRepair } from '../run/run-and-repair.js';

export interface PersistOptions {
  outputDir: string;
  dryRun?: boolean;
  saveReport?: boolean;
  /** Expert jury that reviews (and revises) each generated test before it is written */
  panel?: QualityPanel;
  /** Called after each test review, e.g. for progress output */
  onReview?: (test: GeneratedTest) => void;
  /** Executes specs against the app; when set, failing tests are repaired before the jury sees them */
  runner?: SpecRunner;
  /** Repair rounds per failing test (default 2) */
  maxRepairs?: number;
}

export interface PersistResult {
  tests: GeneratedTest[];
  /** Sources whose test could not be generated */
  failures: GenerationFailure[];
  /** Set when tests could not be executed at all (e.g. Playwright not installed); tests were written unrun */
  runError?: string;
  reportPath?: string;
}

type SerializablePage = Omit<PageAnalysis, 'screenshot'>;
type SerializableFlow = Omit<UserFlow, 'steps'> & { steps: Omit<UserFlow['steps'][number], 'screenshot'>[] };

export type SerializableReport = Omit<ExplorationResult, 'pages' | 'flows'> & {
  pages: SerializablePage[];
  flows: SerializableFlow[];
};

/** Generates specs, runs and repairs them, has the jury review them, then writes specs, manifest, and report. */
export async function generateAndPersist(
  result: ExplorationResult,
  author: TestAuthor,
  options: PersistOptions,
): Promise<PersistResult> {
  const writer = new TestWriter(author, { outputDir: options.outputDir, dryRun: options.dryRun });
  const { tests: generated, failures } = await writer.generate([...result.pages, ...result.flows]);
  // Dry runs preview generation only: no test execution, no jury calls.
  if (options.dryRun) return { tests: generated, failures };

  // Ground truth first: the jury should judge code that runs, not spend revisions on code that will change.
  let runError: string | undefined;
  const runner = options.runner;
  const whenRunnable = async (stage: () => Promise<GeneratedTest[]>, fallback: GeneratedTest[]) => {
    if (!runner || runError) return fallback;
    try {
      return await stage();
    } catch (err) {
      if (!(err instanceof SpecRunnerUnavailableError)) throw err;
      runError = err.message;
      return fallback;
    }
  };

  const executed = await whenRunnable(
    () => runAndRepair(generated, { runner: runner!, author, outputDir: options.outputDir, maxRepairs: options.maxRepairs ?? 2 }),
    generated,
  );
  const reviewed = options.panel?.options.reviewTests
    ? await options.panel.reviewTests(executed, options.onReview)
    : executed;
  const tests = await whenRunnable(() => rerunRevisions(executed, reviewed, { runner: runner!, outputDir: options.outputDir }), reviewed);

  await writer.writeTests(tests);
  await new ManifestManager(options.outputDir).addEntries(buildManifestEntries(tests, result.pages, options.outputDir));
  const reportPath = options.saveReport ? await saveReport(result, options.outputDir) : undefined;
  return { tests, failures, reportPath, ...(runError ? { runError } : {}) };
}

export function buildManifestEntries(
  tests: GeneratedTest[],
  pages: PageAnalysis[],
  outputDir: string,
  now = new Date(),
): ManifestEntry[] {
  return tests.map((test) => ({
    filePath: relative(outputDir, test.filePath).split(sep).join('/'),
    url: test.url,
    source: test.source,
    ariaSnapshot: test.source === 'page' ? pages.find((p) => p.url === test.url)?.ariaSnapshot ?? '' : '',
    generatedAt: now.toISOString(),
    slug: urlToFilename(test.url),
  }));
}

export function toSerializableReport(result: ExplorationResult): SerializableReport {
  return {
    ...result,
    pages: result.pages.map(({ screenshot: _screenshot, ...page }) => page),
    flows: result.flows.map((flow) => ({
      ...flow,
      steps: flow.steps.map(({ screenshot: _screenshot, ...step }) => step),
    })),
  };
}

async function saveReport(result: ExplorationResult, outputDir: string): Promise<string> {
  const reportDir = join(outputDir, '.reports');
  await mkdir(reportDir, { recursive: true });
  const reportPath = join(reportDir, `report-${Date.now()}.json`);
  await writeFile(reportPath, JSON.stringify(toSerializableReport(result), null, 2));
  return reportPath;
}
