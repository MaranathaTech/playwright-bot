import { readFile } from 'fs/promises';
import { createRuntime, defineConfig, generateAndPersist } from '@playwright-ai-bot/core';
import type { ExplorationResult } from '@playwright-ai-bot/core';
import chalk from 'chalk';

interface GenerateOptions {
  output: string;
  provider: string;
  model?: string;
}

export async function generateCommand(reportPath: string, options: GenerateOptions): Promise<void> {
  try {
    console.log(chalk.blue(`Reading report from ${reportPath}...`));

    const raw = await readFile(reportPath, 'utf-8');
    const report = JSON.parse(raw) as Partial<ExplorationResult>;
    const result: ExplorationResult = {
      pages: report.pages ?? [],
      flows: report.flows ?? [],
      appModel: report.appModel,
      startUrl: report.startUrl ?? '',
      duration: report.duration ?? 0,
      pagesExplored: report.pagesExplored ?? report.pages?.length ?? 0,
    };

    const config = defineConfig({
      ai: { provider: options.provider as 'anthropic' | 'openai' | 'ollama', model: options.model },
      output: { dir: options.output },
    });
    const runtime = await createRuntime(config);

    console.log(chalk.blue('Generating tests from report...'));
    const { tests, failures } = await generateAndPersist(result, runtime.author, {
      outputDir: options.output,
      panel: runtime.panel,
      runner: runtime.runner,
      maxRepairs: config.execution.maxRepairs,
    });

    console.log(chalk.green(`Generated ${tests.length} test file(s) in ${options.output}`));
    for (const failure of failures) {
      console.log(chalk.yellow(`  Could not generate a test for ${failure.label}: ${failure.error}`));
    }
  } catch (err) {
    console.error(chalk.red('Failed to generate tests:'), err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
