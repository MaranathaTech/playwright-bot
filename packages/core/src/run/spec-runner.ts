import { spawn } from 'child_process';
import { createRequire } from 'module';
import { mkdir, readFile, rm, writeFile } from 'fs/promises';
import { dirname, join, resolve } from 'path';
import { randomBytes } from 'crypto';
import { parsePlaywrightReport } from './spec-report.js';
import { truncate } from '../util/text.js';

export interface SpecFile {
  /** Path relative to the output directory, POSIX separators */
  file: string;
  code: string;
}

export interface SpecResult {
  file: string;
  passed: boolean;
  durationMs: number;
  error?: string;
  /** The file could not be loaded (e.g. a syntax error), which aborts the whole Playwright run */
  loadError?: boolean;
  /** Every test in the file was skipped or marked fixme */
  skippedAll?: boolean;
  /** Attachment paths from the report (read into failurePage / failureScreenshot by the runner) */
  attachments?: { errorContextPath?: string; screenshotPath?: string };
  /** Accessibility snapshot of the page when the test failed */
  failurePage?: string;
  failureScreenshot?: Buffer;
}

export interface SpecRunner {
  run(files: SpecFile[]): Promise<SpecResult[]>;
}

/** Playwright could not run at all (not installed, no browsers, crashed); not a verdict on any test. */
export class SpecRunnerUnavailableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'SpecRunnerUnavailableError';
  }
}

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export type Exec = (
  command: string,
  args: string[],
  options: { cwd: string; timeoutMs: number; env: NodeJS.ProcessEnv },
) => Promise<ExecResult>;

export interface PlaywrightRunnerOptions {
  baseUrl: string;
  /** Scratch runs are created under <workDir>/.runs so specs resolve the project's @playwright/test */
  workDir: string;
  timeoutMs: number;
  workers: number;
  storageState?: string;
  /** Project directory that has @playwright/test installed; defaults to process.cwd() */
  cwd?: string;
  exec?: Exec;
  /** Locates the Playwright test CLI; defaults to resolving @playwright/test/cli from cwd */
  resolveCli?: (cwd: string) => string;
}

const PER_TEST_TIMEOUT_MS = 30_000;
const SCRATCH_SUFFIX = '.pwbot-run.ts';
const MAX_FAILURE_PAGE_CHARS = 6_000;
const ENV_ALLOWLIST = ['PATH', 'Path', 'HOME', 'USERPROFILE', 'TMP', 'TEMP', 'TMPDIR', 'SystemRoot', 'APPDATA', 'LOCALAPPDATA',
  'LANG', 'LC_ALL', 'TZ', 'DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'CI', 'NODE_PATH', 'NODE_EXTRA_CA_CERTS',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY'];

/** Generated tests are model-written code shaped by crawled content: never hand them API keys or other secrets. */
export function buildRunEnv(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(source).filter(([key, value]) =>
    value !== undefined && (ENV_ALLOWLIST.includes(key) || key.startsWith('PLAYWRIGHT_'))));
}

const defaultResolveCli = (cwd: string) => createRequire(join(cwd, 'noop.js')).resolve('@playwright/test/cli');

/** Runs specs with the project's own Playwright test CLI and reads its JSON report. */
export class PlaywrightCliRunner implements SpecRunner {
  private workDir: string;

  constructor(private options: PlaywrightRunnerOptions) {
    this.workDir = resolve(options.workDir);
  }

  async run(files: SpecFile[]): Promise<SpecResult[]> {
    const results = await this.runOnce(files);
    // Playwright runs nothing when any file fails to load, so run the loadable files again on their own.
    const unloadable = new Set(results.filter((r) => r.loadError).map((r) => r.file));
    if (unloadable.size === 0 || unloadable.size === files.length) return results;
    const retried = await this.runOnce(files.filter((f) => !unloadable.has(f.file)));
    const byFile = new Map(retried.map((r) => [r.file, r]));
    return results.map((r) => byFile.get(r.file) ?? r);
  }

  private async runOnce(files: SpecFile[]): Promise<SpecResult[]> {
    if (files.length === 0) return [];
    const cwd = this.options.cwd ?? process.cwd();
    let cli: string;
    try {
      cli = (this.options.resolveCli ?? defaultResolveCli)(cwd);
    } catch (err) {
      throw new SpecRunnerUnavailableError(`@playwright/test is not installed in ${cwd}; install it to run generated tests`, { cause: err });
    }

    const runDir = join(this.workDir, '.runs', `run-${Date.now()}-${randomBytes(4).toString('hex')}`);
    const specDir = join(runDir, 'specs');
    const reportPath = join(runDir, 'report.json');
    const scratchNames = files.map((f) => f.file.replace(/\.spec\.ts$/, '') + SCRATCH_SUFFIX);
    try {
      for (const [i, f] of files.entries()) {
        const target = join(specDir, scratchNames[i]);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, f.code, 'utf-8');
      }
      const configPath = join(runDir, 'playwright.config.mjs');
      await writeFile(configPath, buildConfig(runDir, specDir, reportPath, this.options), 'utf-8');

      let result: ExecResult;
      try {
        result = await (this.options.exec ?? spawnExec)(process.execPath, [cli, 'test', '--config', configPath], {
          cwd,
          timeoutMs: this.options.timeoutMs + 30_000,
          env: buildRunEnv(process.env),
        });
      } catch (err) {
        throw new SpecRunnerUnavailableError(`Could not start Playwright: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
      }
      const report = await readFile(reportPath, 'utf-8').then(JSON.parse, () => undefined);
      if (!report) {
        const detail = (result.stderr || result.stdout).trim().split('\n').slice(-5).join('\n');
        throw new SpecRunnerUnavailableError(`Playwright produced no report (exit ${result.code}): ${detail}`);
      }
      const parsed = parsePlaywrightReport(report, specDir, scratchNames);
      return Promise.all(parsed.map(async (r, i) => ({ ...await withFailureContext(r), file: files[i].file })));
    } finally {
      await rm(runDir, { recursive: true, force: true });
    }
  }
}

async function withFailureContext(result: SpecResult): Promise<SpecResult> {
  const { attachments, ...rest } = result;
  if (!attachments) return rest;
  const failurePage = attachments.errorContextPath
    ? await readFile(attachments.errorContextPath, 'utf-8').then((t) => truncate(t, MAX_FAILURE_PAGE_CHARS), () => undefined)
    : undefined;
  const failureScreenshot = attachments.screenshotPath ? await readFile(attachments.screenshotPath).catch(() => undefined) : undefined;
  return { ...rest, ...(failurePage ? { failurePage } : {}), ...(failureScreenshot ? { failureScreenshot } : {}) };
}

function buildConfig(runDir: string, specDir: string, reportPath: string, options: PlaywrightRunnerOptions): string {
  const config = {
    testDir: specDir,
    testMatch: `**/*${SCRATCH_SUFFIX}`,
    outputDir: join(runDir, 'results'),
    timeout: PER_TEST_TIMEOUT_MS,
    globalTimeout: options.timeoutMs,
    retries: 0,
    workers: options.workers,
    reporter: [['json', { outputFile: reportPath }]],
    use: {
      baseURL: options.baseUrl,
      headless: true,
      screenshot: 'only-on-failure',
      ...(options.storageState ? { storageState: resolve(options.storageState) } : {}),
    },
  };
  return `export default ${JSON.stringify(config, null, 2)};\n`;
}

/** Spawns in its own process group so a timeout kills Playwright's workers and browsers, not just the parent. */
const spawnExec: Exec = (command, args, { cwd, timeoutMs, env }) => new Promise((resolvePromise, reject) => {
  const detached = process.platform !== 'win32';
  const child = spawn(command, args, { cwd, env, detached });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d: Buffer) => { stdout += d.toString(); });
  child.stderr.on('data', (d: Buffer) => { stderr += d.toString(); });
  const timer = setTimeout(() => {
    try {
      if (detached && child.pid) process.kill(-child.pid, 'SIGKILL');
      else child.kill('SIGKILL');
    } catch {
      // Already exited.
    }
  }, timeoutMs);
  child.on('error', (err) => { clearTimeout(timer); reject(err); });
  child.on('close', (code) => { clearTimeout(timer); resolvePromise({ code, stdout, stderr }); });
});
