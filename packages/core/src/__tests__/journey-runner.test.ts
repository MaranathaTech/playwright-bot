import { describe, it, expect } from 'vitest';
import { JourneyRunner } from '../explorer/journey-runner.js';
import type { JourneyRunnerDeps } from '../explorer/journey-runner.js';
import { RunControl } from '../explorer/run-control.js';
import { FlowExplorer } from '../explorer/flow-explorer.js';
import { QualityPanel } from '../review/quality-panel.js';
import { Jury } from '../judge/jury.js';
import { TestAuthor } from '../codegen/test-author.js';
import { defaultConfig } from '../config.js';
import type { AIProvider, AppModel, PageAnalysis } from '../ai/provider.js';
import type { CompletionRequest, ModelClient } from '../ai/model-client.js';

// An app model with no journeys plans nothing, so no browser context is ever opened.
const emptyModel: AppModel = {
  productSummary: 'Acme',
  personas: [{ id: 'visitor', name: 'Visitor', description: '', goals: [], accessLevel: 'anonymous' }],
  journeys: [],
};
const provider = (model: AppModel | Error): AIProvider => ({
  analyzePageElements: async () => { throw new Error('unused'); },
  decideNextAction: async () => { throw new Error('unused'); },
  synthesizeAppModel: async () => { if (model instanceof Error) throw model; return model; },
  deriveVariants: async () => [],
});
const page: PageAnalysis = {
  url: 'https://x.test/', title: 'Home', screenshot: Buffer.from('png'), ariaSnapshot: '', timestamp: 0,
  elementAnalysis: { pageDescription: '', elements: [], testScenarios: [], formFlows: [] },
};

class CountingClient implements ModelClient {
  requests: CompletionRequest[] = [];
  constructor(private reply: string | Error) {}
  async completeText(req: CompletionRequest): Promise<string> {
    this.requests.push(req);
    if (this.reply instanceof Error) throw this.reply;
    return this.reply;
  }
}

function runner(overrides: Partial<JourneyRunnerDeps>, events: [string, ...unknown[]][]) {
  const ai = overrides.provider ?? provider(emptyModel);
  return new JourneyRunner({
    provider: ai,
    flowExplorer: new FlowExplorer(ai),
    control: new RunControl(),
    settings: defaultConfig.explore.personas,
    hasAuth: false,
    navigationTimeout: 1000,
    isAllowed: () => true,
    newContext: async () => { throw new Error('no journeys should run'); },
    emit: (event, ...args) => events.push([event, ...args]),
    ...overrides,
  });
}

const panelWith = (client: ModelClient, reviewAppModel: boolean) => new QualityPanel(
  client,
  new Jury(client, [{ id: 'qa-lead', title: 'QA lead', focus: 'x' }], { minScore: 7, vetoOnCritical: true }, { delay: async () => {}, maxAttempts: 1 }),
  new TestAuthor(client),
  { maxRevisions: 0, reviewAppModel, reviewTests: true },
);

describe('JourneyRunner (no browser)', () => {
  it('emits the app model and plans nothing when there are no journeys', async () => {
    const events: [string, ...unknown[]][] = [];
    const result = await runner({}, events).run([page], 'https://x.test/');
    expect(result.appModel).toEqual(emptyModel);
    expect(result.flows).toEqual([]);
    expect(events.map((e) => e[0])).toEqual(['appmodel:start', 'appmodel:complete']);
  });

  it('does not call the jury when app-model review is disabled', async () => {
    const client = new CountingClient(JSON.stringify({ issues: [], score: 9, accept: true }));
    const events: [string, ...unknown[]][] = [];
    await runner({ panel: panelWith(client, false) }, events).run([page], 'https://x.test/');
    expect(client.requests).toHaveLength(0);
    expect(events.some((e) => e[0].startsWith('jury:'))).toBe(false);
  });

  it('emits the jury verdict with the revision count', async () => {
    const client = new CountingClient(JSON.stringify({ issues: [], score: 9, accept: true }));
    const events: [string, ...unknown[]][] = [];
    await runner({ panel: panelWith(client, true) }, events).run([page], 'https://x.test/');
    const verdict = events.find((e) => e[0] === 'jury:verdict');
    expect(verdict?.[1]).toBe('app-model');
    expect(verdict?.[2]).toMatchObject({ accepted: true, averageScore: 9 });
    expect(verdict?.[3]).toBe(0);
  });

  it('keeps the unreviewed model and emits jury:error when the jury fails', async () => {
    const events: [string, ...unknown[]][] = [];
    const result = await runner({ panel: panelWith(new CountingClient(new Error('offline')), true) }, events).run([page], 'https://x.test/');
    expect(result.appModel).toEqual(emptyModel);
    expect(events.find((e) => e[0] === 'jury:error')?.[1]).toBe('app-model');
  });

  it('returns no flows and emits appmodel:error when the app model cannot be built', async () => {
    const events: [string, ...unknown[]][] = [];
    const result = await runner({ provider: provider(new Error('model down')) }, events).run([page], 'https://x.test/');
    expect(result).toEqual({ flows: [] });
    expect((events.find((e) => e[0] === 'appmodel:error')?.[1] as Error).message).toBe('model down');
  });
});
