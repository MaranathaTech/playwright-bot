import { describe, it, expect, afterEach } from 'vitest';
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'fs/promises';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { PlaywrightCliRunner, SpecRunnerUnavailableError, buildRunEnv } from '../run/spec-runner.js';
import type { Exec } from '../run/spec-runner.js';

let dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))); dirs = []; });
async function workDir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'pwbot-runner-'));
  dirs.push(d);
  return d;
}

interface Call { args: string[]; config: Record<string, unknown>; specs: string[]; env: NodeJS.ProcessEnv }

/** Fake Playwright: reads the generated config, then writes a JSON report where files containing FAIL fail and SYNTAX fail to load. */
function fakeExec(calls: Call[]): Exec {
  return async (command, args, { env }) => {
    const configPath = args[args.indexOf('--config') + 1];
    const config = (await import(`${configPath}?t=${Date.now()}${Math.random()}`)).default as Record<string, any>;
    const testDir = config.testDir as string;
    const specs = await listFiles(testDir);
    calls.push({ args: [command, ...args], config, specs, env });
    const contents = await Promise.all(specs.map((f) => readFile(join(testDir, f), 'utf-8')));
    const syntax = specs.filter((_, i) => contents[i].includes('SYNTAX'));
    const report = {
      suites: syntax.length ? [] : specs.map((f, i) => ({
        file: f,
        specs: [{ title: 't', ok: !contents[i].includes('FAIL'), tests: [{ results: [{ status: contents[i].includes('FAIL') ? 'failed' : 'passed', duration: 1, error: contents[i].includes('FAIL') ? { message: 'boom' } : undefined }] }] }],
      })),
      errors: syntax.map((f) => ({ message: 'SyntaxError', location: { file: join(testDir, f) } })),
    };
    const reporter = (config.reporter as [string, { outputFile: string }][])[0][1];
    await mkdir(dirname(reporter.outputFile), { recursive: true });
    await writeFile(reporter.outputFile, JSON.stringify(report));
    return { code: 0, stdout: '', stderr: '' };
  };
}

async function listFiles(dir: string, prefix = ''): Promise<string[]> {
  const entries = await readdir(join(dir, prefix), { withFileTypes: true }).catch(() => []);
  const out: string[] = [];
  for (const e of entries) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...await listFiles(dir, rel));
    else out.push(rel);
  }
  return out.sort();
}

const options = async (calls: Call[]) => ({
  baseUrl: 'https://app.test', workDir: await workDir(), timeoutMs: 60_000, workers: 2,
  storageState: '/auth/state.json', exec: fakeExec(calls), resolveCli: () => '/fake/playwright/cli.js',
});

describe('PlaywrightCliRunner', () => {
  it('returns nothing and spawns nothing for an empty batch', async () => {
    const calls: Call[] = [];
    expect(await new PlaywrightCliRunner(await options(calls)).run([])).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('runs the project Playwright CLI with node directly, never npx or a shell', async () => {
    const calls: Call[] = [];
    await new PlaywrightCliRunner(await options(calls)).run([{ file: 'a.spec.ts', code: 'ok' }]);
    expect(calls[0].args.slice(0, 3)).toEqual([process.execPath, '/fake/playwright/cli.js', 'test']);
  });

  it('writes a config with absolute paths, base URL, storage state, no retries, a global timeout and failure screenshots', async () => {
    const calls: Call[] = [];
    await new PlaywrightCliRunner(await options(calls)).run([{ file: 'a.spec.ts', code: 'ok' }]);
    const { config } = calls[0];
    expect(String(config.testDir).startsWith('/')).toBe(true);
    expect(String(config.outputDir).startsWith('/')).toBe(true);
    expect(config).toMatchObject({ retries: 0, workers: 2, globalTimeout: 60_000 });
    expect(config.use).toMatchObject({ baseURL: 'https://app.test', storageState: '/auth/state.json', screenshot: 'only-on-failure' });
  });

  it('resolves a relative work directory to an absolute one', async () => {
    const calls: Call[] = [];
    const base = await options(calls);
    const relative = join('.tmp-runs', `rel-${Date.now()}`);
    dirs.push(join(process.cwd(), relative));
    await new PlaywrightCliRunner({ ...base, workDir: relative }).run([{ file: 'a.spec.ts', code: 'ok' }]);
    expect(String(calls[0].config.testDir).startsWith(process.cwd())).toBe(true);
  });

  it("names scratch specs so a user's default Playwright config would not pick them up, and maps results back", async () => {
    const calls: Call[] = [];
    const [r] = await new PlaywrightCliRunner(await options(calls)).run([{ file: 'flows/v/a.spec.ts', code: 'ok' }]);
    expect(calls[0].specs).toEqual(['flows/v/a.pwbot-run.ts']);
    expect(calls[0].config.testMatch).toBe('**/*.pwbot-run.ts');
    expect(r).toMatchObject({ file: 'flows/v/a.spec.ts', passed: true });
  });

  it('passes only an allowlist of environment variables, never API keys', async () => {
    const calls: Call[] = [];
    process.env.ANTHROPIC_API_KEY = 'secret';
    try {
      await new PlaywrightCliRunner(await options(calls)).run([{ file: 'a.spec.ts', code: 'ok' }]);
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
    }
    expect(calls[0].env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(calls[0].env.PATH).toBe(process.env.PATH);
  });

  it('re-runs the loadable files on their own when one file fails to load', async () => {
    const calls: Call[] = [];
    const results = await new PlaywrightCliRunner(await options(calls)).run([
      { file: 'a.spec.ts', code: 'ok' }, { file: 'b.spec.ts', code: 'SYNTAX' }, { file: 'c.spec.ts', code: 'FAIL' },
    ]);
    expect(calls.map((c) => c.specs)).toEqual([['a.pwbot-run.ts', 'b.pwbot-run.ts', 'c.pwbot-run.ts'], ['a.pwbot-run.ts', 'c.pwbot-run.ts']]);
    expect(results.map((r) => [r.file, r.passed, r.loadError ?? false])).toEqual([['a.spec.ts', true, false], ['b.spec.ts', false, true], ['c.spec.ts', false, false]]);
  });

  it('does not re-run when every file fails to load', async () => {
    const calls: Call[] = [];
    await new PlaywrightCliRunner(await options(calls)).run([{ file: 'b.spec.ts', code: 'SYNTAX' }]);
    expect(calls).toHaveLength(1);
  });

  it('raises SpecRunnerUnavailableError when @playwright/test cannot be found', async () => {
    const calls: Call[] = [];
    const runner = new PlaywrightCliRunner({ ...await options(calls), resolveCli: () => { throw new Error('Cannot find module'); } });
    await expect(runner.run([{ file: 'a.spec.ts', code: 'ok' }])).rejects.toThrow(SpecRunnerUnavailableError);
    await expect(runner.run([{ file: 'a.spec.ts', code: 'ok' }])).rejects.toThrow(/@playwright\/test/);
  });

  it('raises SpecRunnerUnavailableError and cleans up when Playwright produces no report', async () => {
    const opts = await options([]);
    const runner = new PlaywrightCliRunner({ ...opts, exec: async () => ({ code: 1, stdout: '', stderr: 'browserType.launch: Executable does not exist' }) });
    await expect(runner.run([{ file: 'a.spec.ts', code: 'ok' }])).rejects.toThrow(/Executable does not exist/);
    expect(await readdir(join(opts.workDir, '.runs'))).toEqual([]);
  });

  it('raises SpecRunnerUnavailableError and cleans up when the process cannot be spawned', async () => {
    const opts = await options([]);
    const runner = new PlaywrightCliRunner({ ...opts, exec: async () => { throw new Error('spawn ENOENT'); } });
    await expect(runner.run([{ file: 'a.spec.ts', code: 'ok' }])).rejects.toThrow(SpecRunnerUnavailableError);
    expect(await readdir(join(opts.workDir, '.runs'))).toEqual([]);
  });
});

describe('buildRunEnv', () => {
  it('keeps system and Playwright variables and drops everything else', () => {
    const env = buildRunEnv({ PATH: '/bin', HOME: '/h', PLAYWRIGHT_BROWSERS_PATH: '/pw', OPENAI_API_KEY: 'k', DATABASE_URL: 'x', CI: '1' });
    expect(env).toEqual({ PATH: '/bin', HOME: '/h', PLAYWRIGHT_BROWSERS_PATH: '/pw', CI: '1' });
  });
});
