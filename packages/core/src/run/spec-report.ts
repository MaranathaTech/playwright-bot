import { isAbsolute, relative, sep } from 'path';
import type { SpecResult } from './spec-runner.js';

interface ReportResult {
  status?: string;
  duration?: number;
  error?: { message?: string };
  attachments?: { name?: string; path?: string }[];
}
interface ReportSpec { title?: string; ok?: boolean; tests?: { results?: ReportResult[] }[] }
interface ReportSuite { file?: string; specs?: ReportSpec[]; suites?: ReportSuite[] }
interface Report { suites?: ReportSuite[]; errors?: { message?: string; location?: { file?: string } }[] }

const ANSI = /\u001b\[[0-9;]*m/g;

function toPosix(file: string, rootDir: string): string {
  return (isAbsolute(file) ? relative(rootDir, file) : file).split(sep).join('/');
}

function collectSpecs(suite: ReportSuite, rootDir: string, into: Map<string, ReportSpec[]>, inheritedFile?: string): void {
  const file = suite.file ? toPosix(suite.file, rootDir) : inheritedFile;
  if (file) into.set(file, [...(into.get(file) ?? []), ...(suite.specs ?? [])]);
  for (const child of suite.suites ?? []) collectSpecs(child, rootDir, into, file);
}

/** Summarizes a Playwright JSON report into one pass/fail result per expected spec file. */
export function parsePlaywrightReport(raw: unknown, rootDir: string, files: string[]): SpecResult[] {
  const report = raw as Report | undefined;
  if (!report || typeof report !== 'object' || !Array.isArray(report.suites)) {
    return files.map((file) => ({ file, passed: false, durationMs: 0, error: 'Playwright produced no report' }));
  }

  const specsByFile = new Map<string, ReportSpec[]>();
  for (const suite of report.suites) collectSpecs(suite, rootDir, specsByFile);
  const loadErrors = new Map<string, string>();
  const runErrors: string[] = [];
  for (const e of report.errors ?? []) {
    const message = (e.message ?? 'failed').replace(ANSI, '');
    if (e.location?.file) loadErrors.set(toPosix(e.location.file, rootDir), message);
    else runErrors.push(message);
  }
  const runError = runErrors.join('\n');

  return files.map((file) => {
    if (loadErrors.has(file)) return { file, passed: false, durationMs: 0, error: loadErrors.get(file), loadError: true };
    const specs = specsByFile.get(file) ?? [];
    if (specs.length === 0) return { file, passed: false, durationMs: 0, error: 'No tests found in file' };

    const results = specs.flatMap((s) => (s.tests ?? []).flatMap((t) => t.results ?? []));
    const durationMs = results.reduce((sum, r) => sum + (r.duration ?? 0), 0);
    const aborted = results.find((r) => r.status === 'interrupted' || r.status === 'timedOut');
    if (aborted) return { file, passed: false, durationMs, error: `test ${aborted.status}${runError ? `: ${runError}` : ''}` };
    // A run-level error (e.g. the global timeout) means tests that did not actually pass are not trustworthy.
    if (runError && !results.some((r) => r.status === 'passed')) return { file, passed: false, durationMs, error: runError };
    const failing = specs.find((s) => s.ok === false);
    if (!failing) {
      const skippedAll = results.length > 0 && results.every((r) => r.status === 'skipped');
      return skippedAll ? { file, passed: true, durationMs, skippedAll: true } : { file, passed: true, durationMs };
    }

    const failure = (failing.tests ?? []).flatMap((t) => t.results ?? []).find((r) => r.error?.message);
    const message = (failure?.error?.message ?? 'failed').replace(ANSI, '');
    const attachment = (name: string) => failure?.attachments?.find((a) => a.name === name)?.path;
    return {
      file,
      passed: false,
      durationMs,
      error: `${failing.title ?? 'test'}: ${message}`,
      attachments: { errorContextPath: attachment('error-context'), screenshotPath: attachment('screenshot') },
    };
  });
}
