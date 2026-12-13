import { describe, it, expect, vi, afterEach } from 'vitest';
import { ConsoleReporter } from '../reporter.js';
import type { GeneratedTest } from '@playwright-ai-bot/core';

const flow = { name: 'f', startUrl: '/', endUrl: '/', success: true, steps: [] };
const test = (name: string, run?: GeneratedTest['run']): GeneratedTest => ({ filePath: `out/${name}.spec.ts`, code: '', source: 'flow', url: '/', origin: flow, run });

afterEach(() => { vi.restoreAllMocks(); });

function capture(fn: (r: ConsoleReporter) => void): string {
  const lines: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { lines.push(args.join(' ')); });
  const reporter = new ConsoleReporter();
  const spinner = (reporter as unknown as { spinner: { info: (t: string) => void } }).spinner;
  vi.spyOn(spinner, 'info').mockImplementation((text: string) => { lines.push(text); return spinner as never; });
  fn(reporter);
  return lines.join('\n');
}

describe('ConsoleReporter.runSummary', () => {
  it('prints nothing when no test was executed', () => {
    expect(capture((r) => r.runSummary([test('a')]))).toBe('');
  });

  it('counts passing, repaired, quarantined and suspected-defect tests and lists the problems', () => {
    const out = capture((r) => r.runSummary([
      test('ok', { passed: true, repairs: 0 }),
      test('fixed', { passed: true, repairs: 2 }),
      test('skipped', { passed: true, repairs: 0, quarantined: true }),
      test('bad', { passed: false, repairs: 2, error: 'boom: locator not found\nmore detail' }),
      test('defect', { passed: false, repairs: 0, error: 'e', suspectedDefect: 'form accepted an invalid email' }),
    ]));
    expect(out).toContain('Run: 2/5 tests pass against the site (1 repaired, 2 quarantined, 1 suspected app defect)');
    expect(out).toContain('out/bad.spec.ts');
    expect(out).toContain('boom: locator not found');
    expect(out).not.toContain('more detail');
    expect(out).toContain('suspected app defect: out/defect.spec.ts');
    expect(out).toContain('form accepted an invalid email');
  });
});
