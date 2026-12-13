import { Explorer, createRuntime, generateAndPersist, urlToFilename } from '@playwright-ai-bot/core';
import type { PlaywrightBotConfig, UserFlow } from '@playwright-ai-bot/core';
import { existsSync } from 'fs';
import { join } from 'path';
import { loadConfig } from '../config-loader.js';
import { buildCliConfig } from '../cli-config.js';
import type { CliConfigOptions } from '../cli-config.js';
import { ConsoleReporter } from '../reporter.js';

interface GeneratePageOptions extends CliConfigOptions {
  update: boolean;
  dryRun: boolean;
  config?: string;
}

export async function generatePageCommand(url: string, options: GeneratePageOptions): Promise<void> {
  const reporter = new ConsoleReporter();

  try {
    const fileConfig = await loadConfig(options.config);

    const config = buildCliConfig(url, options, fileConfig, { explore: { maxPages: 1 } });

    // Check if test file already exists
    const slug = urlToFilename(url);
    const testFilePath = join(config.output.dir, `${slug}.spec.ts`);

    if (!options.update && existsSync(testFilePath)) {
      reporter.error(
        new Error(`Test file already exists: ${testFilePath}\nUse --update to overwrite.`),
      );
      process.exit(1);
    }

    reporter.pageGenerateStart(url, options.update);

    const runtime = await createRuntime(config);
    const explorer = new Explorer(config, { provider: runtime.provider, panel: runtime.panel ?? null, verifier: runtime.verifier ?? null });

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

    const result = await explorer.analyzePage(url);

    reporter.generatingTests();
    const { tests, failures } = await generateAndPersist(result, runtime.author, {
      outputDir: config.output.dir,
      dryRun: options.dryRun,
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
