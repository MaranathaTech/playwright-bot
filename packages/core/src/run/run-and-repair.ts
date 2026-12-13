import { relative, sep } from 'path';
import type { GeneratedTest } from '../codegen/test-writer.js';
import type { TestAuthor } from '../codegen/test-author.js';
import { describeTestContext } from '../codegen/test-context.js';
import { commentOut, markFixme, toCommentLines, weakensAssertions } from '../codegen/playwright-code.js';
import type { SpecResult, SpecRunner } from './spec-runner.js';

export interface RunAndRepairOptions {
  runner: SpecRunner;
  author: TestAuthor;
  outputDir: string;
  maxRepairs: number;
}

interface Attempt {
  test: GeneratedTest;
  code: string;
  repairs: number;
  passed: boolean;
  quarantined: boolean;
  error?: string;
  lastResult?: SpecResult;
  previousError?: string;
  suspectedDefect?: string;
}

function specPath(test: GeneratedTest, outputDir: string): string {
  return relative(outputDir, test.filePath).split(sep).join('/');
}

/**
 * Runs every test and asks the model to diagnose each failure. Only "test_wrong" diagnoses are rewritten
 * (and only if the rewrite keeps every assertion); "flaky" re-runs unchanged; "app_wrong" and "env" stop.
 * Whatever still fails is quarantined. A SpecRunnerUnavailableError propagates: it says nothing about the tests.
 */
export async function runAndRepair(tests: GeneratedTest[], options: RunAndRepairOptions): Promise<GeneratedTest[]> {
  const attempts: Attempt[] = tests.map((test) => ({ test, code: test.code, repairs: 0, passed: false, quarantined: false }));
  let pending = attempts;

  while (pending.length > 0) {
    const results = await options.runner.run(pending.map((a) => ({ file: specPath(a.test, options.outputDir), code: a.code })));
    const failed: Attempt[] = [];
    pending.forEach((attempt, i) => {
      const result = results[i];
      attempt.lastResult = result;
      if (result?.passed) {
        attempt.passed = true;
        attempt.quarantined = Boolean(result.skippedAll);
        return;
      }
      attempt.previousError = attempt.error;
      attempt.error = result?.error ?? 'failed';
      if (attempt.repairs < options.maxRepairs) failed.push(attempt);
    });

    const retry: Attempt[] = [];
    for (const attempt of failed) {
      if (await repairOnce(attempt, options.author)) retry.push(attempt);
    }
    pending = retry;
  }

  return attempts.map(finalize);
}

/** Returns true when the attempt should run again. */
async function repairOnce(attempt: Attempt, author: TestAuthor): Promise<boolean> {
  let repair;
  try {
    repair = await author.repair(attempt.code, attempt.error!, describeTestContext(attempt.test.origin), {
      failurePage: attempt.lastResult?.failurePage,
      screenshot: attempt.lastResult?.failureScreenshot,
      previousError: attempt.previousError,
    });
  } catch (err) {
    attempt.error = `${attempt.error}; repair failed: ${err instanceof Error ? err.message : String(err)}`;
    return false;
  }

  switch (repair.diagnosis) {
    case 'app_wrong':
      attempt.suspectedDefect = repair.evidence || 'the app did not behave as observed during exploration';
      return false;
    case 'env':
      attempt.error = `${attempt.error}; environment problem: ${repair.evidence}`;
      return false;
    case 'flaky':
      attempt.repairs++;
      return true;
    case 'test_wrong':
      if (weakensAssertions(attempt.code, repair.code)) {
        attempt.error = `${attempt.error}; repair rejected because it weakened assertions`;
        return false;
      }
      attempt.code = repair.code;
      attempt.repairs++;
      return true;
  }
}

function finalize(attempt: Attempt): GeneratedTest {
  const { test, code, repairs, passed, quarantined, error, suspectedDefect, lastResult } = attempt;
  if (passed) {
    return { ...test, code, run: quarantined ? { passed: true, repairs, quarantined: true } : { passed: true, repairs } };
  }
  const run = { passed: false, repairs, error, ...(suspectedDefect ? { suspectedDefect } : {}) };
  if (lastResult?.loadError) {
    return {
      ...test,
      code: ['// playwright-bot run: this test could not be loaded; commented out so it cannot abort your suite', ...toCommentLines(error ?? 'failed'), '', commentOut(code)].join('\n'),
      run,
    };
  }
  const header = suspectedDefect
    ? ['// playwright-bot run: SUSPECTED APP DEFECT; marked test.fixme', ...toCommentLines(suspectedDefect), ...toCommentLines(error ?? 'failed')]
    : [`// playwright-bot run: FAILING after ${repairs} repair attempt(s); marked test.fixme`, ...toCommentLines(error ?? 'failed')];
  return { ...test, code: [...header, '', markFixme(code)].join('\n'), run };
}

/** After the jury edits tests that were already run, run those again and revert any edit that fails. */
export async function rerunRevisions(
  before: GeneratedTest[],
  after: GeneratedTest[],
  options: Pick<RunAndRepairOptions, 'runner' | 'outputDir'>,
): Promise<GeneratedTest[]> {
  const changed = after
    .map((test, i) => ({ test, i }))
    .filter(({ test, i }) => before[i]?.run && test.code !== before[i].code);
  if (changed.length === 0) return after;

  const results = await options.runner.run(changed.map(({ test }) => ({ file: specPath(test, options.outputDir), code: test.code })));
  const updated = [...after];
  changed.forEach(({ test, i }, k) => {
    if (results[k]?.passed) return;
    const reason = results[k]?.error ?? 'failed';
    updated[i] = {
      ...test,
      code: ['// playwright-bot run: jury revision reverted because it failed when run', ...toCommentLines(reason), '', before[i].code].join('\n'),
      run: before[i].run,
      reviewError: `jury revision reverted: ${reason.split('\n')[0]}`,
    };
  });
  return updated;
}
