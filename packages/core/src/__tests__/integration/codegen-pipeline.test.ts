import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, readFile, readdir, rm } from 'fs/promises';
import { existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { generateAndPersist } from '../../codegen/pipeline.js';
import { ManifestManager } from '../../codegen/manifest.js';
import { TestAuthor } from '../../codegen/test-author.js';
import { QualityPanel } from '../../review/quality-panel.js';
import { Jury } from '../../judge/jury.js';
import type { CompletionRequest, ModelClient } from '../../ai/model-client.js';
import type { SpecFile, SpecResult, SpecRunner } from '../../run/spec-runner.js';
import { SpecRunnerUnavailableError } from '../../run/spec-runner.js';
import type { PageAnalysis, UserFlow } from '../../ai/provider.js';
import type { ExplorationResult } from '../../explorer/explorer.js';

const noDelay = { delay: async () => {}, maxAttempts: 1 };

/** Writes `test('<flow name or page url>')`; fails for sources whose name contains "explode". */
class CodeClient implements ModelClient {
  async completeText(req: CompletionRequest): Promise<string> {
    const name = /\*\*Flow Name:\*\* (.+)/.exec(req.prompt)?.[1] ?? /\*\*Page URL:\*\* (.+)/.exec(req.prompt)?.[1] ?? 'unknown';
    if (name.includes('explode')) throw new Error(`cannot write ${name}`);
    return `test('${name}', async () => {});`;
  }
}

const author = new TestAuthor(new CodeClient(), noDelay);
const persona = { id: 'visitor', name: 'Visitor', description: '', goals: [], accessLevel: 'anonymous' as const };
const journey = (name: string) => ({
  name, personaId: 'visitor', kind: 'negative' as const, priority: 'high' as const,
  startUrl: 'https://x.test/signup', objective: '', steps: [], expectedOutcome: '',
});
const flow = (name: string, journeyName: string): UserFlow => ({
  name, startUrl: 'https://x.test/signup', endUrl: 'https://x.test/signup', success: true, steps: [],
  persona, journey: journey(journeyName),
});
const page = (url: string): PageAnalysis => ({
  url, title: 'Page', screenshot: Buffer.from('png'), ariaSnapshot: `- heading "${url}"`, timestamp: 0,
  elementAnalysis: { pageDescription: '', elements: [], testScenarios: [], formFlows: [] },
});
const exploration = (pages: PageAnalysis[], flows: UserFlow[]): ExplorationResult => ({
  pages, flows, appModel: { productSummary: 'Acme', personas: [persona], journeys: [] },
  startUrl: 'https://x.test/', duration: 1, pagesExplored: pages.length,
});
const result = exploration(
  [page('https://x.test/signup')],
  [flow('Visitor: Bad email', 'Bad email'), flow('Visitor: Bad email again', 'Bad email'), flow('Visitor: Оплата', 'Оплата')],
);

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'pwbot-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

describe('generateAndPersist (file system)', () => {
  it('writes page and persona flow specs with the Playwright import added', async () => {
    await generateAndPersist(result, author, { outputDir: dir });

    const flowFiles = (await readdir(join(dir, 'flows', 'visitor'))).sort();
    expect(flowFiles).toEqual(['negative-bad-email-2.spec.ts', 'negative-bad-email.spec.ts', 'negative-journey.spec.ts']);
    const code = await readFile(join(dir, 'flows', 'visitor', 'negative-bad-email.spec.ts'), 'utf-8');
    expect(code).toContain("import { test, expect } from '@playwright/test';");
    expect(code).toContain("test('Visitor: Bad email'");
    expect(existsSync(join(dir, 'signup.spec.ts'))).toBe(true);
  });

  it('gives pages that map to the same file name distinct spec files', async () => {
    const collide = exploration([page('https://x.test/a/b'), page('https://x.test/a-b')], []);
    const { tests } = await generateAndPersist(collide, author, { outputDir: dir });
    expect(new Set(tests.map((t) => t.filePath)).size).toBe(2);
    expect(await readdir(dir)).toHaveLength(3); // two specs + manifest
  });

  it('records every written file in the manifest with relative forward-slash paths', async () => {
    await generateAndPersist(result, author, { outputDir: dir });
    const paths = (await new ManifestManager(dir).allEntries()).map((e) => e.filePath).sort();
    expect(paths).toEqual([
      'flows/visitor/negative-bad-email-2.spec.ts',
      'flows/visitor/negative-bad-email.spec.ts',
      'flows/visitor/negative-journey.spec.ts',
      'signup.spec.ts',
    ]);
  });

  it('skips a source whose generation fails and still writes the rest', async () => {
    const mixed = exploration([page('https://x.test/signup')], [flow('Visitor: explode', 'Boom'), flow('Visitor: Fine', 'Fine')]);
    const { tests, failures } = await generateAndPersist(mixed, author, { outputDir: dir });
    expect(tests.map((t) => t.filePath.replace(dir, ''))).toEqual(['/signup.spec.ts', '/flows/visitor/negative-fine.spec.ts']);
    expect(failures).toEqual([{ label: 'Visitor: explode', error: expect.stringContaining('cannot write Visitor: explode') }]);
  });

  it('saves a JSON report with the app model and no screenshots', async () => {
    const { reportPath } = await generateAndPersist(result, author, { outputDir: dir, saveReport: true });
    const report = JSON.parse(await readFile(reportPath!, 'utf-8'));
    expect(report.appModel.productSummary).toBe('Acme');
    expect(report.pages[0].screenshot).toBeUndefined();
  });

  it('writes nothing on a dry run but still returns the generated tests', async () => {
    const { tests, reportPath } = await generateAndPersist(result, author, { outputDir: dir, dryRun: true, saveReport: true });
    expect(tests).toHaveLength(4);
    expect(reportPath).toBeUndefined();
    expect(await readdir(dir)).toEqual([]);
  });
});

/** Judges accept page tests and reject flow tests; revisions never satisfy them. */
class TestJuryClient implements ModelClient {
  judgeCalls = 0;
  async completeText(req: CompletionRequest): Promise<string> {
    if (req.prompt.includes('independent review panel')) {
      this.judgeCalls++;
      const isPage = req.prompt.includes('Page test for');
      return JSON.stringify(isPage
        ? { score: 8, accept: true, issues: [] }
        : { score: 4, accept: false, issues: [{ severity: 'major', target: 'overall', message: 'asserts nothing observed' }] });
    }
    return "test('revised', async () => {});";
  }
}

const juryPanel = (client: ModelClient, reviewTests = true) => new QualityPanel(
  client,
  new Jury(client, [{ id: 'qa-lead', title: 'QA lead', focus: 'assertions' }], { minScore: 7, vetoOnCritical: true }, noDelay),
  new TestAuthor(client, noDelay),
  { maxRevisions: 1, reviewAppModel: true, reviewTests, minScore: 7 },
);

describe('generateAndPersist with the expert jury (file system)', () => {
  it('writes accepted tests unchanged and annotates the ones the jury rejects', async () => {
    const reviewed: string[] = [];
    const { tests } = await generateAndPersist(result, author, {
      outputDir: dir, panel: juryPanel(new TestJuryClient()), onReview: (test) => reviewed.push(test.filePath),
    });

    const pageCode = await readFile(join(dir, 'signup.spec.ts'), 'utf-8');
    expect(pageCode).not.toContain('jury');
    const flowCode = await readFile(join(dir, 'flows', 'visitor', 'negative-bad-email.spec.ts'), 'utf-8');
    expect(flowCode.startsWith('// playwright-bot jury: NOT ACCEPTED')).toBe(true);
    expect(flowCode).toContain("test('revised'");
    expect(flowCode).toContain("from '@playwright/test'");

    expect(tests.find((t) => t.source === 'page')?.review).toMatchObject({ accepted: true, revisions: 0 });
    expect(tests.find((t) => t.source === 'flow')?.review).toMatchObject({ accepted: false, revisions: 1, averageScore: 4 });
    expect(reviewed).toHaveLength(4);
  });

  it('keeps a test as generated and records the error when its review fails', async () => {
    const failingForFlows: ModelClient = {
      completeText: async (req) => {
        if (req.prompt.includes('Flow test:')) throw new Error('judges offline');
        return JSON.stringify({ score: 9, accept: true, issues: [] });
      },
    };
    const reviewed: string[] = [];
    const { tests } = await generateAndPersist(result, author, {
      outputDir: dir, panel: juryPanel(failingForFlows), onReview: (t) => reviewed.push(t.filePath),
    });

    const flowTest = tests.find((t) => t.source === 'flow')!;
    expect(flowTest.review).toBeUndefined();
    expect(flowTest.reviewError).toMatch(/judges failed/i);
    expect(await readFile(flowTest.filePath, 'utf-8')).not.toContain('jury');
    expect(tests.find((t) => t.source === 'page')?.review?.accepted).toBe(true);
    expect(reviewed).toHaveLength(4);
  });

  it('does not spend jury calls on a dry run', async () => {
    const client = new TestJuryClient();
    const { tests } = await generateAndPersist(result, author, { outputDir: dir, dryRun: true, panel: juryPanel(client) });
    expect(client.judgeCalls).toBe(0);
    expect(tests.every((t) => t.review === undefined)).toBe(true);
  });

  it('skips test review when the panel is configured not to review tests', async () => {
    const client = new TestJuryClient();
    const { tests } = await generateAndPersist(result, author, { outputDir: dir, panel: juryPanel(client, false) });
    expect(client.judgeCalls).toBe(0);
    expect(tests.every((t) => t.review === undefined)).toBe(true);
  });
});

/** Fails specs containing BROKEN; records batches. */
class FakeRunner implements SpecRunner {
  batches: string[][] = [];
  async run(files: SpecFile[]): Promise<SpecResult[]> {
    this.batches.push(files.map((f) => f.file));
    return files.map((f) => ({ file: f.file, passed: !f.code.includes('BROKEN'), durationMs: 1, error: f.code.includes('BROKEN') ? 'boom' : undefined }));
  }
}

describe('generateAndPersist with test execution (file system)', () => {
  it('runs and repairs before the jury, then reverts a jury revision that breaks a passing test', async () => {
    const order: string[] = [];
    const runner = new FakeRunner();
    const tracingRunner: SpecRunner = { run: async (files) => { order.push(`run:${files.length}`); return runner.run(files); } };
    // Generation writes BROKEN for the page test (repaired to FIXED); jury rejects flow tests and revises them into BROKEN code.
    const client: ModelClient = {
      async completeText(req) {
        if (req.prompt.includes('independent review panel')) {
          order.push('jury');
          const isFlow = req.prompt.includes('Flow test:');
          return JSON.stringify(isFlow ? { issues: [], score: 3, accept: false } : { issues: [], score: 9, accept: true });
        }
        if (req.prompt.includes('failed when run against the real application')) { order.push('repair'); return JSON.stringify({ diagnosis: 'test_wrong', evidence: 'x', code: "test('FIXED', async () => {});" }); }
        if (req.prompt.includes('Revise this generated Playwright test')) return "test('BROKEN by jury', async () => {});";
        const name = /\*\*Flow Name:\*\* (.+)/.exec(req.prompt)?.[1] ?? 'page';
        return name === 'page' ? "test('BROKEN page', async () => {});" : `test('${name}', async () => {});`;
      },
    };
    const panel = juryPanel(client);
    const single = exploration([page('https://x.test/signup')], [flow('Visitor: Bad email', 'Bad email')]);

    const { tests } = await generateAndPersist(single, new TestAuthor(client, noDelay), { outputDir: dir, panel, runner: tracingRunner, maxRepairs: 1 });

    expect(order.indexOf('repair')).toBeLessThan(order.indexOf('jury'));
    const pageTest = tests.find((t) => t.source === 'page')!;
    expect(pageTest.run).toEqual({ passed: true, repairs: 1 });
    expect(await readFile(pageTest.filePath, 'utf-8')).toContain("test('FIXED'");

    const flowTest = tests.find((t) => t.source === 'flow')!;
    const flowCode = await readFile(flowTest.filePath, 'utf-8');
    expect(flowCode).toContain('jury revision reverted');
    expect(flowCode).toContain("test('Visitor: Bad email'");
    expect(flowCode).not.toMatch(/^test\('BROKEN by jury'/m);
    expect(flowTest.run?.passed).toBe(true);
  });

  it('writes the tests unrun with a warning when the runner is unavailable', async () => {
    const runner: SpecRunner = { run: async () => { throw new SpecRunnerUnavailableError('@playwright/test is not installed'); } };
    const { tests, runError } = await generateAndPersist(result, author, { outputDir: dir, runner, maxRepairs: 1 });
    expect(runError).toContain('@playwright/test is not installed');
    expect(tests.every((t) => t.run === undefined)).toBe(true);
    expect(await readFile(join(dir, 'signup.spec.ts'), 'utf-8')).not.toContain('fixme');
  });

  it('runs and repairs without a jury, writing repaired code and updating the manifest', async () => {
    const runner = new FakeRunner();
    const client: ModelClient = {
      async completeText(req) {
        if (req.prompt.includes('failed when run against the real application')) return JSON.stringify({ diagnosis: 'test_wrong', evidence: 'x', code: "test('FIXED', async () => {});" });
        return "test('BROKEN', async () => {});";
      },
    };
    const single = exploration([page('https://x.test/signup')], []);
    const { tests } = await generateAndPersist(single, new TestAuthor(client, noDelay), { outputDir: dir, runner, maxRepairs: 1 });
    expect(runner.batches).toHaveLength(2);
    expect(tests[0].run).toEqual({ passed: true, repairs: 1 });
    expect(await readFile(join(dir, 'signup.spec.ts'), 'utf-8')).toContain("test('FIXED'");
    expect((await new ManifestManager(dir).allEntries()).map((e) => e.filePath)).toEqual(['signup.spec.ts']);
  });

  it('does not execute tests on a dry run', async () => {
    const runner = new FakeRunner();
    await generateAndPersist(result, author, { outputDir: dir, dryRun: true, runner, maxRepairs: 1 });
    expect(runner.batches).toEqual([]);
  });
});
