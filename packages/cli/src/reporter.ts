import chalk from 'chalk';
import ora from 'ora';
import type { PlaywrightBotConfig, CheckResult, AppModel, GeneratedTest, GenerationFailure, UserFlow, Verdict } from '@playwright-ai-bot/core';

export class ConsoleReporter {
  private spinner = ora();
  private startTime = 0;

  start(config: PlaywrightBotConfig): void {
    this.startTime = Date.now();
    console.log('');
    console.log(chalk.bold('playwright-bot'));
    console.log(chalk.dim('AI-powered Playwright test generator'));
    console.log('');
    console.log(`  URL:       ${chalk.cyan(config.baseUrl)}`);
    console.log(`  Provider:  ${chalk.cyan(config.ai.provider)}${config.ai.model ? ` (${config.ai.model})` : ''}`);
    console.log(`  Depth:     ${chalk.cyan(String(config.explore.depth))}`);
    console.log(`  Max pages: ${chalk.cyan(String(config.explore.maxPages))}`);
    console.log(`  Output:    ${chalk.cyan(config.output.dir)}`);
    console.log('');
  }

  pageStart(url: string, index: number): void {
    this.spinner.start(chalk.dim(`[${index + 1}] `) + `Analyzing ${chalk.cyan(url)}`);
  }

  pageComplete(index: number): void {
    this.spinner.succeed(chalk.dim(`[${index + 1}] `) + 'Page analyzed');
  }

  pageError(url: string, error: Error): void {
    this.spinner.fail(`Failed: ${url} — ${chalk.red(error.message)}`);
  }

  flowStart(objective: string): void {
    this.spinner.start(`Exploring flow: ${chalk.yellow(objective)}`);
  }

  flowComplete(flow?: UserFlow): void {
    if (!flow?.outcome) {
      this.spinner.succeed('Flow complete');
      return;
    }
    const check = flow.verified === true ? chalk.green(' (verified)') : flow.verified === false ? chalk.red(' (disputed by verifier)') : '';
    const message = `${flow.name}: ${flow.outcome}${check}`;
    if (flow.success) this.spinner.succeed(message);
    else this.spinner.warn(message);
  }

  flowError(objective: string, error: Error): void {
    this.spinner.fail(`Flow failed: ${objective} — ${chalk.red(error.message)}`);
  }

  appModelStart(pageCount: number): void {
    console.log('');
    this.spinner.start(`Inferring personas and journeys from ${pageCount} page(s)...`);
  }

  appModelComplete(model: AppModel, plannedJourneys: number): void {
    this.spinner.succeed(`App model: ${model.personas.length} persona(s), ${plannedJourneys} journey(s) planned`);
    console.log(chalk.dim(`  ${model.productSummary}`));
    for (const persona of model.personas) {
      console.log(`  ${chalk.magenta(persona.name)} ${chalk.dim(`(${persona.accessLevel})`)} — ${persona.description}`);
    }
    console.log('');
  }

  appModelError(error: Error): void {
    this.spinner.fail(`Could not build app model — ${chalk.red(error.message)}. Skipping persona journeys.`);
  }

  appModelVerdict(verdict: Verdict, revisions: number): void {
    const score = `${verdict.averageScore.toFixed(1)}/10`;
    const rounds = revisions > 0 ? ` after ${revisions} revision(s)` : '';
    if (verdict.accepted) {
      console.log(`  ${chalk.green('Jury approved')} the test plan (${score}${rounds})`);
    } else {
      console.log(`  ${chalk.yellow('Jury did not approve')} the test plan (${score}${rounds}); continuing with the best version`);
      for (const issue of verdict.issues.slice(0, 3)) {
        console.log(chalk.dim(`    [${issue.severity}] ${issue.judge}: ${issue.message}`));
      }
    }
    console.log('');
  }

  juryError(subject: string, error: Error): void {
    console.log(chalk.yellow(`  Jury could not review the ${subject} — ${error.message}`));
  }

  testReviewed(test: GeneratedTest): void {
    if (!test.review) return;
    const { accepted, averageScore, revisions } = test.review;
    const label = accepted ? chalk.green('approved') : chalk.yellow('flagged');
    this.spinner.text = `Jury ${label} ${test.filePath} (${averageScore.toFixed(1)}/10${revisions ? `, ${revisions} revision(s)` : ''})`;
  }

  reviewSummary(tests: GeneratedTest[]): void {
    const reviewed = tests.filter((t) => t.review);
    if (reviewed.length === 0 && !tests.some((t) => t.reviewError)) return;
    const flagged = reviewed.filter((t) => !t.review!.accepted);
    const revised = reviewed.filter((t) => t.review!.revisions > 0).length;
    this.spinner.info(`Jury: ${reviewed.length - flagged.length}/${reviewed.length} tests approved, ${revised} revised`);
    for (const test of flagged) {
      console.log(chalk.yellow(`  flagged: ${test.filePath}`) + chalk.dim(' (see the NOT ACCEPTED header)'));
    }
    for (const test of tests.filter((t) => t.reviewError)) {
      console.log(chalk.yellow(`  not reviewed: ${test.filePath}`) + chalk.dim(` — ${test.reviewError}`));
    }
  }

  runSummary(tests: GeneratedTest[]): void {
    const executed = tests.filter((t) => t.run);
    if (executed.length === 0) return;
    const passing = executed.filter((t) => t.run!.passed && !t.run!.quarantined).length;
    const repaired = executed.filter((t) => t.run!.passed && t.run!.repairs > 0).length;
    const quarantined = executed.filter((t) => t.run!.quarantined || (!t.run!.passed && !t.run!.suspectedDefect)).length;
    const defects = executed.filter((t) => t.run!.suspectedDefect);
    this.spinner.info(`Run: ${passing}/${executed.length} tests pass against the site (${repaired} repaired, ${quarantined} quarantined, ${defects.length} suspected app defect)`);
    for (const test of executed.filter((t) => !t.run!.passed && !t.run!.suspectedDefect)) {
      console.log(chalk.yellow(`  quarantined (test.fixme): ${test.filePath}`) + chalk.dim(` — ${(test.run!.error ?? '').split('\n')[0]}`));
    }
    for (const test of defects) {
      console.log(chalk.red(`  suspected app defect: ${test.filePath}`) + chalk.dim(` — ${test.run!.suspectedDefect}`));
    }
  }

  generationFailures(failures: GenerationFailure[]): void {
    for (const failure of failures) {
      console.log(chalk.yellow(`  Could not generate a test for ${failure.label}: ${failure.error}`));
    }
  }

  progress(visited: number, total: number): void {
    // Progress is shown inline with page start/complete
    void visited;
    void total;
  }

  generatingTests(): void {
    console.log('');
    this.spinner.start('Generating test files...');
  }

  complete(pagesExplored: number, testsGenerated: number, duration: number, dryRun: boolean): void {
    this.spinner.succeed('Done');
    console.log('');
    console.log(chalk.bold('Summary'));
    console.log(`  Pages explored:  ${chalk.green(String(pagesExplored))}`);
    console.log(`  Tests generated: ${chalk.green(String(testsGenerated))}`);
    console.log(`  Duration:        ${chalk.green(formatDuration(duration))}`);
    if (dryRun) {
      console.log(chalk.yellow('  (dry run — no files written)'));
    }
    console.log('');
  }

  error(error: Error): void {
    this.spinner.fail(chalk.red(error.message));
  }

  pageGenerateStart(url: string, update: boolean): void {
    console.log('');
    console.log(chalk.bold('playwright-bot generate-page'));
    console.log('');
    console.log(`  URL:    ${chalk.cyan(url)}`);
    console.log(`  Mode:   ${update ? chalk.yellow('update') : chalk.green('new')}`);
    console.log('');
  }

  checkStart(url?: string): void {
    console.log('');
    console.log(chalk.bold('playwright-bot check'));
    console.log('');
    if (url) {
      console.log(`  URL: ${chalk.cyan(url)}`);
    } else {
      console.log(`  Checking ${chalk.cyan('all')} manifest entries`);
    }
    console.log('');
  }

  checkResult(result: CheckResult): void {
    const similarity = `${Math.round(result.similarity * 100)}%`;

    switch (result.status) {
      case 'fresh':
        console.log(`  ${chalk.green('OK')}      ${result.url} (${similarity})`);
        break;
      case 'stale':
        console.log(`  ${chalk.yellow('STALE')}   ${result.url} (${similarity}) — ${result.changeSummary}`);
        break;
      case 'missing':
        console.log(`  ${chalk.red('MISSING')} ${result.url}`);
        break;
      case 'error':
        console.log(`  ${chalk.red('ERROR')}   ${result.url} — ${result.error}`);
        break;
    }
  }

  checkSummary(results: CheckResult[]): void {
    const fresh = results.filter((r) => r.status === 'fresh').length;
    const stale = results.filter((r) => r.status === 'stale').length;
    const missing = results.filter((r) => r.status === 'missing').length;
    const errors = results.filter((r) => r.status === 'error').length;

    console.log('');
    console.log(chalk.bold('Summary'));
    console.log(`  Fresh:   ${chalk.green(String(fresh))}`);
    if (stale > 0) console.log(`  Stale:   ${chalk.yellow(String(stale))}`);
    if (missing > 0) console.log(`  Missing: ${chalk.red(String(missing))}`);
    if (errors > 0) console.log(`  Errors:  ${chalk.red(String(errors))}`);
    console.log('');
  }

  fixStart(url: string): void {
    this.spinner.start(`Regenerating test for ${chalk.cyan(url)}`);
  }

  fixComplete(url: string): void {
    this.spinner.succeed(`Regenerated test for ${chalk.cyan(url)}`);
  }
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  return `${minutes}m ${remainingSeconds}s`;
}
