import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer } from 'http';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import { mkdir, readdir, rm } from 'fs/promises';
import { join, resolve } from 'path';
import { PlaywrightCliRunner } from '../../run/spec-runner.js';

// Runs live inside the package so specs resolve the dev dependency @playwright/test.
const workDir = resolve(__dirname, '../../../.tmp-runs/runner-test');
let server: Server;
let baseUrl: string;

beforeAll(async () => {
  server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<html><body><h1>Welcome</h1><button>Go</button></body></html>');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await mkdir(workDir, { recursive: true });
});

afterAll(async () => {
  await new Promise((r) => server.close(r));
  await rm(workDir, { recursive: true, force: true });
});

const header = "import { test, expect } from '@playwright/test';\n";

describe('PlaywrightCliRunner (real Playwright)', () => {
  it('reports passing, failing, unloadable and fixme specs against the base URL', async () => {
    const runner = new PlaywrightCliRunner({ baseUrl, workDir, timeoutMs: 120_000, workers: 1, cwd: resolve(__dirname, '../../..') });
    const results = await runner.run([
      { file: 'pass.spec.ts', code: `${header}test('sees welcome', async ({ page }) => { await page.goto('/'); await expect(page.getByRole('heading', { name: 'Welcome' })).toBeVisible(); });` },
      { file: 'flows/v/fail.spec.ts', code: `${header}test('wrong text', async ({ page }) => { await page.goto('/'); await expect(page.getByText('Goodbye')).toBeVisible({ timeout: 1000 }); });` },
      { file: 'syntax.spec.ts', code: `${header}test('broken', async ( => {});` },
      { file: 'later.spec.ts', code: `${header}test.fixme('not yet', async () => {});` },
    ]);

    const byFile = Object.fromEntries(results.map((r) => [r.file, r]));
    expect(byFile['pass.spec.ts'].passed).toBe(true);
    expect(byFile['flows/v/fail.spec.ts'].passed).toBe(false);
    expect(byFile['flows/v/fail.spec.ts'].error).toContain('Goodbye');
    expect(byFile['syntax.spec.ts'].passed).toBe(false);
    expect(byFile['later.spec.ts'].passed).toBe(true);
  }, 180_000);

  it('cleans up its scratch run directory', async () => {
    const runner = new PlaywrightCliRunner({ baseUrl, workDir, timeoutMs: 120_000, workers: 1, cwd: resolve(__dirname, '../../..') });
    await runner.run([{ file: 'a.spec.ts', code: `${header}test('a', async () => {});` }]);
    expect(await readdir(join(workDir, '.runs'))).toEqual([]);
  }, 180_000);

  it('works with a relative work directory, as with the default output dir', async () => {
    const cwd = resolve(__dirname, '../../..');
    const previous = process.cwd();
    process.chdir(cwd);
    try {
      const runner = new PlaywrightCliRunner({ baseUrl, workDir: '.tmp-runs/relative-test', timeoutMs: 120_000, workers: 1, cwd });
      const [r] = await runner.run([{ file: 'a.spec.ts', code: `${header}test('ok', async ({ page }) => { await page.goto('/'); await expect(page.getByRole('heading')).toHaveText('Welcome'); });` }]);
      expect(r.passed).toBe(true);
    } finally {
      process.chdir(previous);
    }
  }, 180_000);

  it('captures the page and a screenshot at the moment of failure', async () => {
    const runner = new PlaywrightCliRunner({ baseUrl, workDir, timeoutMs: 120_000, workers: 1, cwd: resolve(__dirname, '../../..') });
    const [r] = await runner.run([{ file: 'f.spec.ts', code: `${header}test('wrong', async ({ page }) => { await page.goto('/'); await expect(page.getByText('Goodbye')).toBeVisible({ timeout: 500 }); });` }]);
    expect(r.passed).toBe(false);
    expect(r.failurePage).toContain('Welcome');
    expect(r.failureScreenshot?.length).toBeGreaterThan(100);
  }, 180_000);

  it('stops a run that exceeds the timeout instead of waiting for it', async () => {
    const runner = new PlaywrightCliRunner({ baseUrl, workDir, timeoutMs: 3_000, workers: 1, cwd: resolve(__dirname, '../../..') });
    const started = Date.now();
    const results = await runner.run([{ file: 'slow.spec.ts', code: `${header}test('slow', async () => { await new Promise((r) => setTimeout(r, 25_000)); });` }])
      .catch((err: Error) => err);
    expect(Date.now() - started).toBeLessThan(20_000);
    const failed = results instanceof Error || results.every((r) => !r.passed);
    expect(failed).toBe(true);
  }, 60_000);
});
