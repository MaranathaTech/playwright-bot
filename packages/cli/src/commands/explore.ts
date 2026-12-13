import { Explorer, createRuntime, generateAndPersist } from '@playwright-ai-bot/core';
import type { PlaywrightBotConfig, AppModel, UserFlow, Verdict } from '@playwright-ai-bot/core';
import { loadConfig } from '../config-loader.js';
import { buildCliConfig } from '../cli-config.js';
import type { CliConfigOptions } from '../cli-config.js';
import { ConsoleReporter } from '../reporter.js';

interface ExploreOptions extends CliConfigOptions {
  dryRun: boolean;
  config?: string;
}

export async function exploreCommand(url: string, options: ExploreOptions): Promise<void> {
  const reporter = new ConsoleReporter();

  try {
    const fileConfig = await loadConfig(options.config);

    const config = buildCliConfig(url, options, fileConfig);

    reporter.start(config);

    const runtime = await createRuntime(config);
    const explorer = new Explorer(config, { provider: runtime.provider, panel: runtime.panel ?? null, verifier: runtime.verifier ?? null });

    // Wire up events
    explorer.on('page:start', (pageUrl: string, index: number) => {
      reporter.pageStart(pageUrl, index);
    });

    explorer.on('page:complete', (_analysis: unknown, index: number) => {
      reporter.pageComplete(index);
    });

    explorer.on('page:error', (pageUrl: string, error: Error) => {
      reporter.pageError(pageUrl, error);
    });

    explorer.on('flow:start', (objective: string) => {
      reporter.flowStart(objective);
    });

    explorer.on('flow:complete', (flow: UserFlow) => {
      reporter.flowComplete(flow);
    });

    explorer.on('flow:error', (objective: string, error: Error) => {
      reporter.flowError(objective, error);
    });

    explorer.on('appmodel:start', (pageCount: number) => {
      reporter.appModelStart(pageCount);
    });

    explorer.on('appmodel:complete', (model: AppModel, plannedJourneys: number) => {
      reporter.appModelComplete(model, plannedJourneys);
    });

    explorer.on('appmodel:error', (error: Error) => {
      reporter.appModelError(error);
    });

    explorer.on('jury:verdict', (_subject: string, verdict: Verdict, revisions: number) => {
      reporter.appModelVerdict(verdict, revisions);
    });

    explorer.on('variants:error', (source: string, error: Error) => {
      reporter.flowError(`variants of ${source}`, error);
    });

    explorer.on('jury:error', (_subject: string, error: Error) => {
      reporter.juryError('app model', error);
    });

    explorer.on('progress', (visited: number, total: number) => {
      reporter.progress(visited, total);
    });

    // Run exploration
    const result = await explorer.explore(url);

    reporter.generatingTests();
    const { tests, failures } = await generateAndPersist(result, runtime.author, {
      outputDir: config.output.dir,
      dryRun: options.dryRun,
      saveReport: config.output.saveReport,
      panel: runtime.panel,
      runner: runtime.runner,
      maxRepairs: config.execution.maxRepairs,
      onReview: (test) => reporter.testReviewed(test),
    });
    reporter.runSummary(tests);
    reporter.reviewSummary(tests);
    reporter.generationFailures(failures);

    reporter.complete(result.pagesExplored, tests.length, result.duration, options.dryRun);
  } catch (err) {
    reporter.error(err instanceof Error ? err : new Error(String(err)));
    process.exit(1);
  }
}
