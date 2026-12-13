import { EventEmitter } from 'events';
import type { BrowserContext, Page } from 'playwright-core';
import type { PlaywrightBotConfig } from '../config.js';
import type { AIProvider, AppModel, PageAnalysis, Persona, UserFlow } from '../ai/provider.js';
import { BrowserManager } from '../browser/browser-manager.js';
import { PageCapture } from '../browser/page-capture.js';
import { Crawler } from './crawler.js';
import { PageAnalyzer } from './page-analyzer.js';
import { FlowExplorer } from './flow-explorer.js';
import { AuthHandler } from './auth-handler.js';
import { JourneyRunner } from './journey-runner.js';
import { RunControl } from './run-control.js';
import { createUrlFilter } from './url-filter.js';
import { createRuntime } from '../runtime.js';
import type { StepVerifier } from './step-verifier.js';
import type { QualityPanel } from '../review/quality-panel.js';
import type { Verdict } from '../judge/jury.js';

export interface ExplorationResult {
  pages: PageAnalysis[];
  flows: UserFlow[];
  appModel?: AppModel;
  startUrl: string;
  duration: number;
  pagesExplored: number;
}

export interface ExplorerEvents {
  'page:start': (url: string, index: number) => void;
  'page:complete': (analysis: PageAnalysis, index: number) => void;
  'page:error': (url: string, error: Error) => void;
  'flow:start': (name: string) => void;
  'flow:complete': (flow: UserFlow) => void;
  'flow:error': (name: string, error: Error) => void;
  'appmodel:start': (pageCount: number) => void;
  'appmodel:complete': (model: AppModel, plannedJourneys: number) => void;
  'appmodel:error': (error: Error) => void;
  'jury:verdict': (subject: 'app-model', verdict: Verdict, revisions: number) => void;
  'jury:error': (subject: 'app-model', error: Error) => void;
  'variants:error': (sourceFlow: string, error: Error) => void;
  'verify:error': (error: Error) => void;
  'progress': (visited: number, total: number) => void;
  'complete': (result: ExplorationResult) => void;
}

export interface ExplorerDeps {
  /** Replaces the provider built from config.ai */
  provider?: AIProvider;
  /** Replaces the jury built from config.jury; null disables it */
  panel?: QualityPanel | null;
  /** Replaces the verifier built from config.explore.verification; null disables it */
  verifier?: StepVerifier | null;
}

interface Session {
  context: BrowserContext;
  provider: AIProvider;
  panel?: QualityPanel;
  pageAnalyzer: PageAnalyzer;
  flowExplorer: FlowExplorer;
}

type RunOutput = Pick<ExplorationResult, 'pages' | 'flows' | 'appModel'>;

export class Explorer extends EventEmitter {
  private browserManager: BrowserManager;
  private control = new RunControl();
  private authHandler: AuthHandler;

  constructor(
    private config: PlaywrightBotConfig,
    private deps: ExplorerDeps = {},
  ) {
    super();
    this.browserManager = new BrowserManager({
      headed: config.browser.headed,
      viewportWidth: config.browser.viewportWidth,
      viewportHeight: config.browser.viewportHeight,
      storageState: config.auth?.storageState,
    });
    this.authHandler = new AuthHandler(config.auth);
  }

  async explore(url?: string): Promise<ExplorationResult> {
    const startUrl = url ?? this.config.baseUrl;
    if (!startUrl) throw new Error('No URL provided. Set baseUrl in config or pass a URL.');
    const { explore } = this.config;

    return this.withSession(startUrl, async (session) => {
      const crawler = new Crawler({
        strategy: explore.strategy,
        maxPages: explore.maxPages,
        include: explore.include,
        exclude: explore.exclude,
      });
      crawler.seed(startUrl);
      const personaMode = explore.depth >= 2 && explore.personas.enabled;
      const pages: PageAnalysis[] = [];
      const flows: UserFlow[] = [];

      let nextUrl: string | null;
      while ((nextUrl = crawler.next()) !== null) {
        await this.control.waitWhilePaused();
        if (this.control.isStopped) break;

        const pageUrl = nextUrl;
        await this.visit(session, pageUrl, pages.length, async (page, analysis) => {
          pages.push(analysis);
          crawler.addLinks((await new PageCapture().capture(page)).links);
          this.emit('progress', crawler.visitedCount, explore.maxPages);
          if (!personaMode && explore.depth >= 2) {
            flows.push(...await this.runScenarioFlows(session, page, pageUrl, analysis));
          }
        });
      }

      if (!personaMode || pages.length === 0 || this.control.isStopped) return { pages, flows };

      const journeys = await this.journeyRunner(session, crawler.isAllowed).run(pages, startUrl);
      return { pages, flows: [...flows, ...journeys.flows], appModel: journeys.appModel };
    });
  }

  async analyzePage(url: string): Promise<ExplorationResult> {
    return this.withSession(url, async (session) => {
      const pages: PageAnalysis[] = [];
      const flows: UserFlow[] = [];
      await this.visit(session, url, 0, async (page, analysis) => {
        pages.push(analysis);
        this.emit('progress', 1, 1);
        if (this.config.explore.depth >= 2) {
          flows.push(...await this.runScenarioFlows(session, page, url, analysis));
        }
      });
      return { pages, flows };
    });
  }

  pause(): void {
    this.control.pause();
  }

  resume(): void {
    this.control.resume();
  }

  stop(): void {
    this.control.stop();
  }

  private async withSession(startUrl: string, run: (session: Session) => Promise<RunOutput>): Promise<ExplorationResult> {
    const startTime = Date.now();
    const { provider, panel, verifier } = await this.resolveDeps();
    const { verification } = this.config.explore;
    const context = await this.browserManager.launch();
    try {
      await this.authHandler.setup(context);
      const session: Session = {
        context,
        provider,
        panel,
        pageAnalyzer: new PageAnalyzer(provider),
        flowExplorer: new FlowExplorer(provider, {
          maxSteps: this.config.explore.maxStepsPerFlow,
          actionTimeout: Math.min(10_000, this.config.browser.timeout),
          verifier,
          verifySteps: verification.steps,
          minConfidence: verification.minConfidence,
          onVerifyError: (error) => this.emit('verify:error', error),
          isAllowed: createUrlFilter(this.config.explore.include, this.config.explore.exclude),
        }),
      };
      const output = await run(session);
      const result: ExplorationResult = {
        ...output,
        startUrl,
        duration: Date.now() - startTime,
        pagesExplored: output.pages.length,
      };
      this.emit('complete', result);
      return result;
    } finally {
      await this.browserManager.close();
    }
  }

  /** Uses injected dependencies, building only what is missing from config. */
  private async resolveDeps(): Promise<{ provider: AIProvider; panel?: QualityPanel; verifier?: StepVerifier }> {
    const { provider, panel, verifier } = this.deps;
    const pick = <T>(injected: T | null | undefined, built: T | undefined) => (injected === null ? undefined : injected ?? built);
    if (provider && panel !== undefined && verifier !== undefined) {
      return { provider, panel: pick(panel, undefined), verifier: pick(verifier, undefined) };
    }
    const runtime = await createRuntime(this.config);
    return { provider: provider ?? runtime.provider, panel: pick(panel, runtime.panel), verifier: pick(verifier, runtime.verifier) };
  }

  /** Opens and analyzes one URL; failures are emitted and isolated to that page. */
  private async visit(
    session: Session,
    url: string,
    index: number,
    onAnalyzed: (page: Page, analysis: PageAnalysis) => Promise<void>,
  ): Promise<void> {
    let page: Page | undefined;
    try {
      this.emit('page:start', url, index);
      page = await session.context.newPage();
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: this.config.browser.timeout });
      const analysis = await session.pageAnalyzer.analyze(page);
      this.emit('page:complete', analysis, index);
      await onAnalyzed(page, analysis);
    } catch (err) {
      this.emit('page:error', url, toError(err));
    } finally {
      await page?.close().catch(() => {});
    }
  }

  /** Legacy depth-2 mode: one flow per high-priority scenario of a single page. */
  private async runScenarioFlows(session: Session, page: Page, url: string, analysis: PageAnalysis): Promise<UserFlow[]> {
    const flows: UserFlow[] = [];
    for (const scenario of analysis.elementAnalysis.testScenarios) {
      if (this.control.isStopped) break;
      if (scenario.priority !== 'high') continue;

      this.emit('flow:start', scenario.name);
      try {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: this.config.browser.timeout });
        const flow = await session.flowExplorer.explore(page, scenario.description, { control: this.control, kind: scenario.kind });
        flows.push(flow);
        this.emit('flow:complete', flow);
      } catch (err) {
        this.emit('flow:error', scenario.name, toError(err));
      }
    }
    return flows;
  }

  private journeyRunner(session: Session, isAllowed: (url: string) => boolean): JourneyRunner {
    const auth = this.config.auth;
    return new JourneyRunner({
      provider: session.provider,
      panel: session.panel,
      flowExplorer: session.flowExplorer,
      control: this.control,
      settings: this.config.explore.personas,
      hasAuth: Boolean(auth?.storageState || auth?.credentials || auth?.setupScript),
      navigationTimeout: this.config.browser.timeout,
      isAllowed,
      newContext: (persona) => this.journeyContext(persona),
      emit: (event, ...args) => this.emit(event, ...args),
    });
  }

  private async journeyContext(persona: Persona): Promise<BrowserContext> {
    const signedIn = persona.accessLevel !== 'anonymous';
    const context = await this.browserManager.newContext({ withStorageState: signedIn });
    try {
      if (signedIn) await this.authHandler.setup(context);
      return context;
    } catch (err) {
      await context.close().catch(() => {});
      throw err;
    }
  }
}

function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}
