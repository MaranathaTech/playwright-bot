import { describe, it, expect } from 'vitest';
import { runAndRepair, rerunRevisions } from '../run/run-and-repair.js';
import type { SpecRunner, SpecFile, SpecResult } from '../run/spec-runner.js';
import { SpecRunnerUnavailableError } from '../run/spec-runner.js';
import { TestAuthor } from '../codegen/test-author.js';
import type { CompletionRequest, ModelClient } from '../ai/model-client.js';
import type { GeneratedTest } from '../codegen/test-writer.js';
import type { UserFlow } from '../ai/provider.js';

/** Fails any spec whose code contains "BROKEN"; records every batch it was asked to run. */
class FakeRunner implements SpecRunner {
  batches: string[][] = [];
  async run(files: SpecFile[]): Promise<SpecResult[]> {
    this.batches.push(files.map((f) => f.file));
    return files.map((f) => (f.code.includes('BROKEN')
      ? { file: f.file, passed: false, durationMs: 1, error: `failed: ${f.file}` }
      : { file: f.file, passed: true, durationMs: 1 }));
  }
}

/** Repairs by replacing BROKEN with FIXED (diagnosis test_wrong), unless the code contains "HOPELESS". */
class RepairClient implements ModelClient {
  prompts: string[] = [];
  requests: CompletionRequest[] = [];
  constructor(private diagnose: (code: string) => { diagnosis: string; evidence: string; code?: string } = (code) => ({
    diagnosis: 'test_wrong', evidence: 'locator changed', code: code.includes('HOPELESS') ? code : code.replace('BROKEN', 'FIXED'),
  })) {}
  async completeText(req: CompletionRequest): Promise<string> {
    this.prompts.push(req.prompt);
    this.requests.push(req);
    const code = /## Failing test\n```ts\n([\s\S]*?)```/.exec(req.prompt)?.[1] ?? '';
    const answer = this.diagnose(code);
    return JSON.stringify({ ...answer, code: answer.code ?? code });
  }
}

const flow: UserFlow = { name: 'f', startUrl: 'https://x.test/', endUrl: 'https://x.test/', success: true, steps: [], finalAriaSnapshot: '- status: Welcome' };
const outputDir = '/out';
const test = (name: string, code: string): GeneratedTest => ({
  filePath: `/out/flows/${name}.spec.ts`, code, source: 'flow', url: 'https://x.test/', origin: flow,
});

describe('runAndRepair', () => {
  it('runs every test once and leaves passing tests untouched', async () => {
    const runner = new FakeRunner();
    const [result] = await runAndRepair([test('a', "test('a', () => {});")], { runner, author: new TestAuthor(new RepairClient()), outputDir, maxRepairs: 2 });
    expect(runner.batches).toEqual([['flows/a.spec.ts']]);
    expect(result.run).toEqual({ passed: true, repairs: 0 });
    expect(result.code).toBe("test('a', () => {});");
  });

  it('repairs a failing test with the error and the observed page, then re-runs only that test', async () => {
    const runner = new FakeRunner();
    const client = new RepairClient();
    const results = await runAndRepair(
      [test('ok', "test('ok', () => {});"), test('bad', "test('BROKEN', () => {});")],
      { runner, author: new TestAuthor(client), outputDir, maxRepairs: 2 },
    );
    expect(runner.batches).toEqual([['flows/ok.spec.ts', 'flows/bad.spec.ts'], ['flows/bad.spec.ts']]);
    expect(client.prompts[0]).toContain('failed: flows/bad.spec.ts');
    expect(client.prompts[0]).toContain('- status: Welcome');
    expect(results[1].code).toContain("test('FIXED'");
    expect(results[1].run).toEqual({ passed: true, repairs: 1 });
  });

  it('marks a test that still fails after maxRepairs as test.fixme with the last error', async () => {
    const runner = new FakeRunner();
    const [result] = await runAndRepair([test('h', "test('BROKEN HOPELESS', () => {});")], { runner, author: new TestAuthor(new RepairClient()), outputDir, maxRepairs: 2 });
    expect(runner.batches).toHaveLength(3);
    expect(result.run).toEqual({ passed: false, repairs: 2, error: 'failed: flows/h.spec.ts' });
    expect(result.code.startsWith('// playwright-bot run: FAILING after 2 repair attempt(s)')).toBe(true);
    expect(result.code).toContain("test.fixme('BROKEN HOPELESS'");
  });

  it('marks a failing test fixme without repairs when maxRepairs is 0', async () => {
    const client = new RepairClient();
    const [result] = await runAndRepair([test('b', "test('BROKEN', () => {});")], { runner: new FakeRunner(), author: new TestAuthor(client), outputDir, maxRepairs: 0 });
    expect(client.prompts).toEqual([]);
    expect(result.run?.passed).toBe(false);
    expect(result.code).toContain('test.fixme(');
  });

  it('keeps the last runnable version when a repair call fails', async () => {
    const failing: ModelClient = { completeText: async () => { throw new Error('author offline'); } };
    const [result] = await runAndRepair(
      [test('b', "test('BROKEN', () => {});")],
      { runner: new FakeRunner(), author: new TestAuthor(failing, { delay: async () => {}, maxAttempts: 1 }), outputDir, maxRepairs: 2 },
    );
    expect(result.run).toMatchObject({ passed: false, repairs: 0 });
    expect(result.run?.error).toContain('author offline');
    expect(result.code).toContain('test.fixme(');
  });

  it('quarantines a suspected app defect without rewriting the test', async () => {
    const client = new RepairClient(() => ({ diagnosis: 'app_wrong', evidence: 'the form accepted an invalid email' }));
    const [result] = await runAndRepair([test('d', "test('BROKEN', () => {});")], { runner: new FakeRunner(), author: new TestAuthor(client), outputDir, maxRepairs: 2 });
    expect(client.prompts).toHaveLength(1);
    expect(result.run).toMatchObject({ passed: false, repairs: 0, suspectedDefect: 'the form accepted an invalid email' });
    expect(result.code).toContain('SUSPECTED APP DEFECT');
    expect(result.code).toContain("test.fixme('BROKEN'");
  });

  it('rejects a repair that weakens assertions and quarantines the original', async () => {
    const original = "test('BROKEN', async () => { await expect(page.getByRole('status')).toHaveText('Invalid email'); });";
    const client = new RepairClient(() => ({ diagnosis: 'test_wrong', evidence: 'x', code: "test('FIXED', async () => { await expect(page.getByRole('status')).toBeVisible(); });" }));
    const [result] = await runAndRepair([test('w', original)], { runner: new FakeRunner(), author: new TestAuthor(client), outputDir, maxRepairs: 2 });
    expect(result.run?.passed).toBe(false);
    expect(result.run?.error).toMatch(/weakened assertions/);
    expect(result.code).toContain("toHaveText('Invalid email')");
  });

  it('re-runs a test diagnosed as flaky without changing it', async () => {
    let calls = 0;
    const runner: SpecRunner = { run: async (files) => files.map((f) => ({ file: f.file, passed: calls++ > 0, durationMs: 1, error: 'timeout' })) };
    const client = new RepairClient(() => ({ diagnosis: 'flaky', evidence: 'timing' }));
    const [result] = await runAndRepair([test('f', "test('a', () => {});")], { runner, author: new TestAuthor(client), outputDir, maxRepairs: 2 });
    expect(result.run).toEqual({ passed: true, repairs: 1 });
    expect(result.code).toBe("test('a', () => {});");
  });

  it('gives the repairer the page and screenshot at failure time and the previous attempt', async () => {
    const shot = Buffer.from('failure-png');
    const runner: SpecRunner = {
      run: async (files) => files.map((f) => ({ file: f.file, passed: false, durationMs: 1, error: `err for ${f.code.slice(6, 12)}`, failurePage: '- heading "Server error"', failureScreenshot: shot })),
    };
    const client = new RepairClient((code) => ({ diagnosis: 'test_wrong', evidence: 'x', code: code.replace('BROKEN', 'BROKE2') }));
    await runAndRepair([test('c', "test('BROKEN', () => {});")], { runner, author: new TestAuthor(client), outputDir, maxRepairs: 2 });
    expect(client.prompts[0]).toContain('- heading "Server error"');
    expect(client.requests[0].images).toEqual([shot]);
    expect(client.prompts[1]).toContain('err for BROKEN');
  });

  it('comments out a test that still cannot be loaded so it cannot abort the suite', async () => {
    const runner: SpecRunner = { run: async (files) => files.map((f) => ({ file: f.file, passed: false, durationMs: 0, error: 'SyntaxError', loadError: true })) };
    const [result] = await runAndRepair([test('s', "test('a', ( => {});")], { runner, author: new TestAuthor(new RepairClient()), outputDir, maxRepairs: 1 });
    expect(result.code.split('\n').every((l) => l === '' || l.startsWith('//'))).toBe(true);
    expect(result.code).toMatch(/could not be loaded/);
  });

  it('treats a missing runner result as a failure', async () => {
    const runner: SpecRunner = { run: async () => [] };
    const [result] = await runAndRepair([test('m', "test('a', () => {});")], { runner, author: new TestAuthor(new RepairClient()), outputDir, maxRepairs: 0 });
    expect(result.run).toMatchObject({ passed: false, error: 'failed' });
  });

  it('records a repair failure in a later round after an earlier repair', async () => {
    let n = 0;
    const client: ModelClient = { completeText: async () => { if (n++ > 0) throw new Error('author down'); return JSON.stringify({ diagnosis: 'test_wrong', evidence: 'x', code: "test('BROKEN again', () => {});" }); } };
    const [result] = await runAndRepair([test('r', "test('BROKEN', () => {});")], { runner: new FakeRunner(), author: new TestAuthor(client, { delay: async () => {}, maxAttempts: 1 }), outputDir, maxRepairs: 3 });
    expect(result.run?.repairs).toBe(1);
    expect(result.run?.error).toContain('repair failed');
  });

  it('marks tests whose file only has skipped or fixme tests as quarantined', async () => {
    const runner: SpecRunner = { run: async (files) => files.map((f) => ({ file: f.file, passed: true, durationMs: 0, skippedAll: true })) };
    const [result] = await runAndRepair([test('q', "test.fixme('a', () => {});")], { runner, author: new TestAuthor(new RepairClient()), outputDir, maxRepairs: 1 });
    expect(result.run).toEqual({ passed: true, repairs: 0, quarantined: true });
  });

  it('propagates an unavailable runner instead of blaming the tests', async () => {
    const runner: SpecRunner = { run: async () => { throw new SpecRunnerUnavailableError('no playwright'); } };
    await expect(runAndRepair([test('u', "test('a', () => {});")], { runner, author: new TestAuthor(new RepairClient()), outputDir, maxRepairs: 1 }))
      .rejects.toThrow(SpecRunnerUnavailableError);
  });

  it('returns an empty batch without invoking the runner', async () => {
    const runner = new FakeRunner();
    expect(await runAndRepair([], { runner, author: new TestAuthor(new RepairClient()), outputDir, maxRepairs: 1 })).toEqual([]);
    expect(runner.batches).toEqual([]);
  });
});

describe('rerunRevisions', () => {
  it('re-runs only tests whose code changed since they passed, and reverts revisions that break them', async () => {
    const runner = new FakeRunner();
    const passed = [test('same', "test('a', () => {});"), test('changed-ok', "test('b', () => {});"), test('changed-bad', "test('c', () => {});")]
      .map((t) => ({ ...t, run: { passed: true, repairs: 0 } }));
    const revised = [passed[0], { ...passed[1], code: "test('b2', () => {});" }, { ...passed[2], code: "test('BROKEN', () => {});" }];

    const results = await rerunRevisions(passed, revised, { runner, outputDir });

    expect(runner.batches).toEqual([['flows/changed-ok.spec.ts', 'flows/changed-bad.spec.ts']]);
    expect(results[1].code).toBe("test('b2', () => {});");
    expect(results[2].code.startsWith('// playwright-bot run: jury revision reverted')).toBe(true);
    expect(results[2].code).toContain("test('c', () => {});");
    expect(results[2].code).not.toContain('BROKEN');
    expect(results[2].run).toEqual(passed[2].run);
    expect(results[2].reviewError).toMatch(/reverted/);
  });

  it('also re-runs jury edits to quarantined tests and reverts them if they fail', async () => {
    const runner = new FakeRunner();
    const quarantined = [{ ...test('q', "test.fixme('BROKEN', () => {});"), run: { passed: false, repairs: 2, error: 'boom' } }];
    const revised = [{ ...quarantined[0], code: "test('BROKEN', () => {});" }];
    const [result] = await rerunRevisions(quarantined, revised, { runner, outputDir });
    expect(runner.batches).toEqual([['flows/q.spec.ts']]);
    expect(result.code).toContain("test.fixme('BROKEN'");
  });

  it('does nothing when no passing test changed', async () => {
    const runner = new FakeRunner();
    const passed = [{ ...test('a', "test('a', () => {});"), run: { passed: true, repairs: 0 } }];
    expect(await rerunRevisions(passed, passed, { runner, outputDir })).toEqual(passed);
    expect(runner.batches).toEqual([]);
  });
});
