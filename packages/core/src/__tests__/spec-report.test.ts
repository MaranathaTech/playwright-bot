import { describe, it, expect } from 'vitest';
import { parsePlaywrightReport } from '../run/spec-report.js';

const result = (status: string, duration = 10, message?: string) => ({ status, duration, ...(message ? { error: { message } } : {}) });
const spec = (title: string, ok: boolean, results: object[]) => ({ title, ok, tests: [{ results }] });

const report = {
  suites: [
    { title: 'pass.spec.ts', file: 'pass.spec.ts', specs: [spec('a', true, [result('passed', 120)])], suites: [] },
    {
      title: 'fail.spec.ts', file: 'fail.spec.ts', specs: [],
      suites: [{
        title: 'Visitor', file: 'fail.spec.ts', suites: [],
        specs: [
          spec('ok', true, [result('passed', 5)]),
          spec('broken', false, [result('failed', 30, '\u001b[31mError: expect(locator).toBeVisible()\u001b[39m\nLocator: getByText(\'Welcome\')')]),
        ],
      }],
    },
    { title: 'fixme.spec.ts', file: 'flows/v/fixme.spec.ts', specs: [spec('later', true, [result('skipped', 0)])], suites: [] },
  ],
  errors: [
    { message: 'SyntaxError: Unexpected token (3:5)', location: { file: '/run/dir/syntax.spec.ts', line: 3, column: 5 } },
  ],
};

describe('parsePlaywrightReport', () => {
  const results = parsePlaywrightReport(report, '/run/dir', ['pass.spec.ts', 'fail.spec.ts', 'flows/v/fixme.spec.ts', 'syntax.spec.ts', 'empty.spec.ts']);
  const byFile = Object.fromEntries(results.map((r) => [r.file, r]));

  it('passes a file whose specs all passed, summing durations', () => {
    expect(byFile['pass.spec.ts']).toMatchObject({ file: 'pass.spec.ts', passed: true, durationMs: 120 });
  });

  it('fails a file with any failing spec, including nested describe suites, and strips ANSI codes', () => {
    expect(byFile['fail.spec.ts'].passed).toBe(false);
    expect(byFile['fail.spec.ts'].error).toBe("broken: Error: expect(locator).toBeVisible()\nLocator: getByText('Welcome')");
  });

  it('counts skipped and fixme tests as not failing, but flags a file where every test was skipped', () => {
    expect(byFile['flows/v/fixme.spec.ts'].passed).toBe(true);
    expect(byFile['flows/v/fixme.spec.ts'].skippedAll).toBe(true);
    expect(byFile['pass.spec.ts'].skippedAll).toBeUndefined();
  });

  it('returns the failure context and screenshot attachment paths of the failing test', () => {
    const withAttachments = {
      suites: [{ file: 'f.spec.ts', specs: [spec('x', false, [{ status: 'failed', duration: 1, error: { message: 'e' }, attachments: [
        { name: 'screenshot', path: '/r/test-failed-1.png', contentType: 'image/png' },
        { name: 'error-context', path: '/r/error-context.md', contentType: 'text/markdown' },
      ] }])] }],
    };
    const [r] = parsePlaywrightReport(withAttachments, '/r', ['f.spec.ts']);
    expect(r.attachments).toEqual({ errorContextPath: '/r/error-context.md', screenshotPath: '/r/test-failed-1.png' });
  });

  it('fails a file that could not be loaded, using the top-level error', () => {
    expect(byFile['syntax.spec.ts']).toMatchObject({ passed: false, loadError: true, error: 'SyntaxError: Unexpected token (3:5)' });
    expect(byFile['empty.spec.ts'].loadError).toBeUndefined();
  });

  it('fails an expected file that produced no tests at all', () => {
    expect(byFile['empty.spec.ts']).toMatchObject({ passed: false, error: expect.stringMatching(/no tests/i) });
  });

  it('returns one result per expected file in the given order', () => {
    expect(results.map((r) => r.file)).toEqual(['pass.spec.ts', 'fail.spec.ts', 'flows/v/fixme.spec.ts', 'syntax.spec.ts', 'empty.spec.ts']);
  });

  it('fails interrupted or timed-out tests even when the spec is not marked failed', () => {
    const interrupted = { suites: [{ file: 'slow.spec.ts', specs: [spec('slow', true, [result('interrupted', 3000)])] }] };
    expect(parsePlaywrightReport(interrupted, '/r', ['slow.spec.ts'])[0]).toMatchObject({ passed: false, error: expect.stringMatching(/interrupted/) });
  });

  it('applies a run-level error without a file (e.g. global timeout) to every file that did not pass', () => {
    const global = {
      suites: [
        { file: 'done.spec.ts', specs: [spec('a', true, [result('passed', 5)])] },
        { file: 'slow.spec.ts', specs: [spec('b', true, [result('skipped', 0)])] },
      ],
      errors: [{ message: 'Timed out waiting 3s for the entire test run' }],
    };
    const [done, slow] = parsePlaywrightReport(global, '/r', ['done.spec.ts', 'slow.spec.ts']);
    expect(done.passed).toBe(true);
    expect(slow).toMatchObject({ passed: false, error: expect.stringContaining('Timed out waiting 3s') });
  });

  it('treats a missing or malformed report as every file failing', () => {
    expect(parsePlaywrightReport(undefined, '/x', ['a.spec.ts'])).toEqual([{ file: 'a.spec.ts', passed: false, durationMs: 0, error: expect.stringMatching(/no report/i) }]);
  });
});
