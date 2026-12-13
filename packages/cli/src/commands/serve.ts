import { WebSocketServer, WebSocket } from 'ws';
import { ZodError } from 'zod';
import { Explorer, defineConfig, createRuntime, generateAndPersist } from '@playwright-ai-bot/core';
import type { AppModel, ExplorationResult, PlaywrightBotConfig, PageAnalysis, UserFlow, Verdict, DeepPartial } from '@playwright-ai-bot/core';
import chalk from 'chalk';
import { loadConfig } from '../config-loader.js';
import { generateToken, isAuthorizedRequest, isOriginAllowed, parseStartPayload } from '../serve-security.js';

interface ServeOptions {
  port: string;
  host: string;
  allowOrigin?: string;
}

interface WSMessage {
  type: string;
  payload?: unknown;
}

/** The part of Explorer the server drives; lets tests substitute a stub. */
export interface ExplorerLike {
  // any[] mirrors EventEmitter.on so both Explorer and EventEmitter-based stubs fit.
  on(event: string, listener: (...args: any[]) => void): unknown;
  explore(url?: string): Promise<unknown>;
  pause(): void;
  resume(): void;
  stop(): void;
}

export interface ServeServerOptions {
  port: number;
  host?: string;
  token: string;
  allowedOrigins?: string[];
  loadFileConfig?: () => Promise<DeepPartial<PlaywrightBotConfig> | undefined>;
  createExplorer?: (config: PlaywrightBotConfig) => ExplorerLike;
}

export async function serveCommand(options: ServeOptions): Promise<void> {
  const token = generateToken();
  const port = parseInt(options.port, 10);
  const server = createServeServer({
    port,
    host: options.host,
    token,
    allowedOrigins: options.allowOrigin?.split(',').map((o) => o.trim()).filter(Boolean),
  });

  server.once('listening', () => {
    console.log(chalk.green(`WebSocket server listening on ws://${options.host}:${port}`));
    console.log(`Connect the React dev panel with: ${chalk.cyan(`ws://${options.host === '0.0.0.0' ? 'localhost' : options.host}:${port}/?token=${token}`)}`);
    console.log(chalk.dim('The token changes on every start. Keep it private: anyone with it can run explorations.'));
  });
}

/** WebSocket server for the dev panel: loopback by default, token + Origin checked on every connection. */
export function createServeServer(options: ServeServerOptions): WebSocketServer {
  const loadFileConfig = options.loadFileConfig ?? (() => loadConfig());
  const createExplorer = options.createExplorer ?? ((config) => new Explorer(config));

  const wss = new WebSocketServer({
    port: options.port,
    host: options.host ?? '127.0.0.1',
    verifyClient: (info, done) => {
      if (!isAuthorizedRequest(info.req.url, options.token)) return done(false, 401, 'Unauthorized');
      if (!isOriginAllowed(info.req.headers.origin, options.allowedOrigins ?? [])) return done(false, 403, 'Forbidden origin');
      done(true);
    },
  });

  wss.on('connection', (ws) => {
    console.log(chalk.blue('Client connected'));
    let explorer: ExplorerLike | null = null;

    const startRun = async (payload: unknown) => {
      if (explorer) throw new Error('An exploration is already running; stop it first.');
      const { url, config: clientConfig } = parseStartPayload(payload);
      const fileConfig = await loadFileConfig();
      const config = defineConfig({ ...fileConfig, ...clientConfig, ai: fileConfig?.ai, auth: fileConfig?.auth, output: fileConfig?.output, baseUrl: url });
      const run = createExplorer(config);
      explorer = run;
      wireEvents(ws, run, config);
      run.explore(url)
        .catch((err) => sendError(ws, errorMessage(err)))
        .finally(() => { if (explorer === run) explorer = null; });
      send(ws, 'started', { url });
    };

    ws.on('message', async (data) => {
      try {
        const msg: WSMessage = JSON.parse(data.toString());
        switch (msg.type) {
          case 'start':
            await startRun(msg.payload);
            break;
          case 'pause':
            explorer?.pause();
            send(ws, 'paused', {});
            break;
          case 'resume':
            explorer?.resume();
            send(ws, 'resumed', {});
            break;
          case 'stop':
            explorer?.stop();
            explorer = null;
            send(ws, 'stopped', {});
            break;
          default:
            sendError(ws, `Unknown message type: ${msg.type}`);
        }
      } catch (err) {
        sendError(ws, errorMessage(err));
      }
    });

    ws.on('close', () => {
      console.log(chalk.dim('Client disconnected'));
      explorer?.stop();
      explorer = null;
    });
  });

  return wss;
}

function wireEvents(ws: WebSocket, explorer: ExplorerLike, config: PlaywrightBotConfig): void {
  explorer.on('page:start', (url: string, index: number) => send(ws, 'page:start', { url, index }));
  explorer.on('page:complete', (analysis: PageAnalysis, index: number) => send(ws, 'page:complete', {
    index,
    url: analysis.url,
    title: analysis.title,
    screenshot: analysis.screenshot.toString('base64'),
    elementCount: analysis.elementAnalysis.elements.length,
    scenarioCount: analysis.elementAnalysis.testScenarios.length,
  }));
  explorer.on('page:error', (url: string, error: Error) => send(ws, 'page:error', { url, error: error.message }));
  explorer.on('flow:start', (objective: string) => send(ws, 'flow:start', { objective }));
  explorer.on('flow:complete', (flow: UserFlow) => send(ws, 'flow:complete', {
    name: flow.name,
    startUrl: flow.startUrl,
    endUrl: flow.endUrl,
    stepCount: flow.steps.length,
    success: flow.success,
    outcome: flow.outcome,
    verified: flow.verified,
    derivedFrom: flow.journey?.derivedFrom,
    persona: flow.persona?.name,
    kind: flow.journey?.kind,
  }));
  explorer.on('flow:error', (name: string, error: Error) => send(ws, 'flow:error', { name, error: error.message }));
  explorer.on('appmodel:complete', (model: AppModel, plannedJourneys: number) => send(ws, 'appmodel:complete', {
    productSummary: model.productSummary,
    personas: model.personas.map((p) => ({ id: p.id, name: p.name, accessLevel: p.accessLevel })),
    plannedJourneys,
  }));
  explorer.on('appmodel:error', (error: Error) => send(ws, 'appmodel:error', { error: error.message }));
  explorer.on('jury:verdict', (subject: string, verdict: Verdict, revisions: number) => send(ws, 'jury:verdict', {
    subject, accepted: verdict.accepted, averageScore: verdict.averageScore, revisions, issues: verdict.issues,
  }));
  explorer.on('progress', (visited: number, total: number) => send(ws, 'progress', { visited, total }));
  explorer.on('complete', (result: ExplorationResult) => {
    // EventEmitter does not await listeners, so failures must be reported here rather than rejected.
    generateTests(ws, result, config).catch((err) => sendError(ws, `Failed to generate tests: ${errorMessage(err)}`));
  });
}

async function generateTests(ws: WebSocket, result: ExplorationResult, config: PlaywrightBotConfig): Promise<void> {
  const runtime = await createRuntime(config);
  const { tests, failures } = await generateAndPersist(result, runtime.author, {
    outputDir: config.output.dir,
    saveReport: config.output.saveReport,
    panel: runtime.panel,
    runner: runtime.runner,
    maxRepairs: config.execution.maxRepairs,
    onReview: (test) => send(ws, 'test:reviewed', { filePath: test.filePath, review: test.review }),
  });
  send(ws, 'complete', {
    pagesExplored: result.pagesExplored,
    testsGenerated: tests.length,
    failures,
    duration: result.duration,
    tests: tests.map((t) => ({ filePath: t.filePath, code: t.code, source: t.source, url: t.url, review: t.review })),
  });
}

function errorMessage(err: unknown): string {
  if (err instanceof ZodError) return err.issues.map((i) => `${i.path.join('.') || 'payload'}: ${i.message}`).join('; ');
  return err instanceof Error ? err.message : String(err);
}

function send(ws: WebSocket, type: string, payload: unknown): void {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type, payload }));
}

function sendError(ws: WebSocket, message: string): void {
  send(ws, 'error', { message });
}
