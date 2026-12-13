import type { BrowserContext } from 'playwright-core';
import type { PersonaSettings } from '../config.js';
import type { AIProvider, AppModel, AppModelBudget, Journey, PageAnalysis, PageSummary, Persona, UserFlow } from '../ai/provider.js';
import type { FlowExplorer } from './flow-explorer.js';
import type { RunControl } from './run-control.js';
import type { QualityPanel } from '../review/quality-panel.js';
import {
  acceptVariants,
  buildJourneyObjective,
  planJourneys,
  selectRepresentativeScreenshots,
  summarizePages,
} from './app-model.js';

export interface JourneyRunnerDeps {
  provider: AIProvider;
  /** Expert jury that reviews and revises the app model before journeys run */
  panel?: QualityPanel;
  flowExplorer: FlowExplorer;
  control: RunControl;
  settings: PersonaSettings;
  hasAuth: boolean;
  navigationTimeout: number;
  isAllowed: (url: string) => boolean;
  /** Fresh, isolated context for one journey, signed in when the persona needs it */
  newContext: (persona: Persona) => Promise<BrowserContext>;
  emit: (event: string, ...args: unknown[]) => void;
}

/** Builds the app model from crawled pages and explores each planned journey as its persona. */
export class JourneyRunner {
  constructor(private deps: JourneyRunnerDeps) {}

  async run(pages: PageAnalysis[], startUrl: string): Promise<{ appModel?: AppModel; flows: UserFlow[] }> {
    const { settings, emit } = this.deps;

    const summaries = summarizePages(pages);
    const screenshots = selectRepresentativeScreenshots(pages, settings.maxScreenshots);
    const budget = { maxPersonas: settings.maxPersonas, maxJourneysPerPersona: settings.maxJourneysPerPersona, hasAuth: this.deps.hasAuth };
    let appModel: AppModel;
    try {
      emit('appmodel:start', pages.length);
      appModel = await this.deps.provider.synthesizeAppModel(
        summaries,
        screenshots,
        budget,
      );
    } catch (err) {
      emit('appmodel:error', toError(err));
      return { flows: [] };
    }

    appModel = await this.reviewAppModel(appModel, summaries, budget, screenshots);

    const planned = planJourneys(appModel, {
      maxPersonas: settings.maxPersonas,
      maxJourneysPerPersona: settings.maxJourneysPerPersona,
      kinds: settings.kinds,
      hasAuth: this.deps.hasAuth,
      baseUrl: startUrl,
      isAllowed: this.deps.isAllowed,
    });
    emit('appmodel:complete', appModel, planned.length);

    const flows: UserFlow[] = [];
    for (const { persona, journey } of planned) {
      await this.deps.control.waitWhilePaused();
      if (this.deps.control.isStopped) break;
      const flow = await this.runJourney(persona, journey);
      if (flow) flows.push(flow);
    }

    flows.push(...await this.runVariants(flows, startUrl, planned.map((p) => p.journey)));
    return { appModel, flows };
  }

  private async runJourney(persona: Persona, journey: Journey): Promise<UserFlow | undefined> {
    const name = `${persona.name}: ${journey.name}`;
    this.deps.emit('flow:start', name);
    let context: BrowserContext | undefined;
    try {
      context = await this.deps.newContext(persona);
      const page = await context.newPage();
      await page.goto(journey.startUrl, { waitUntil: 'domcontentloaded', timeout: this.deps.navigationTimeout });
      const flow = await this.deps.flowExplorer.explore(page, buildJourneyObjective(persona, journey), {
        control: this.deps.control,
        expectedOutcome: journey.expectedOutcome,
        kind: journey.kind,
      });
      const personaFlow: UserFlow = { ...flow, name, persona, journey };
      this.deps.emit('flow:complete', personaFlow);
      return personaFlow;
    } catch (err) {
      this.deps.emit('flow:error', name, toError(err));
      return undefined;
    } finally {
      await context?.close().catch(() => {});
    }
  }

  /**
   * Second pass: edge/negative variants of happy journeys that succeeded (success already accounts for
   * verifier disputes). Variants never repeat a planned journey, and their total never exceeds the plan size.
   */
  private async runVariants(flows: UserFlow[], startUrl: string, planned: Journey[]): Promise<UserFlow[]> {
    const { settings, provider, control, emit } = this.deps;
    const max = settings.maxVariantsPerJourney;
    if (max <= 0) return [];

    const variantFlows: UserFlow[] = [];
    const existing: Pick<Journey, 'name' | 'objective'>[] = [...planned];
    let budget = Math.max(1, planned.length);
    const sources = flows.filter((f) => f.journey?.kind === 'happy' && f.success && f.persona);
    for (const source of sources) {
      if (control.isStopped || budget <= 0) break;
      let variants: Journey[];
      try {
        variants = acceptVariants(await provider.deriveVariants(source, max, existing), source, {
          maxVariants: Math.min(max, budget), kinds: settings.kinds, baseUrl: startUrl, isAllowed: this.deps.isAllowed, existing,
        });
        existing.push(...variants);
        budget -= variants.length;
      } catch (err) {
        emit('variants:error', source.name, toError(err));
        continue;
      }
      for (const variant of variants) {
        await control.waitWhilePaused();
        if (control.isStopped) break;
        const flow = await this.runJourney(source.persona!, variant);
        if (flow) variantFlows.push(flow);
      }
    }
    return variantFlows;
  }

  private async reviewAppModel(appModel: AppModel, pages: PageSummary[], budget: AppModelBudget, screenshots: Buffer[]): Promise<AppModel> {
    const { panel, emit } = this.deps;
    if (!panel?.options.reviewAppModel) return appModel;
    try {
      const reviewed = await panel.reviewAppModel(appModel, pages, budget, screenshots);
      emit('jury:verdict', 'app-model', reviewed.verdict, reviewed.revisions);
      return reviewed.value;
    } catch (err) {
      emit('jury:error', 'app-model', toError(err));
      return appModel;
    }
  }
}

function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}
