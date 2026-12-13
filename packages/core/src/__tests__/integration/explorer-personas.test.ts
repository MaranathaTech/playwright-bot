import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer } from 'http';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import { Explorer } from '../../explorer/explorer.js';
import { defineConfig } from '../../config.js';
import { QualityPanel } from '../../review/quality-panel.js';
import { Jury } from '../../judge/jury.js';
import { TestAuthor } from '../../codegen/test-author.js';
import type { Verdict } from '../../judge/jury.js';
import type { CompletionRequest, ModelClient } from '../../ai/model-client.js';
import type { StepVerifier, VerifyInput } from '../../explorer/step-verifier.js';
import type { DeepPartial, PlaywrightBotConfig } from '../../config.js';
import type {
  AIProvider,
  ActionDecision,
  AppModel,
  AppModelBudget,
  FlowStep,
  Journey,
  PageElementAnalysis,
  StepVerdict,
  PageSummary,
  UserFlow,
} from '../../ai/provider.js';

const PAGES: Record<string, string> = {
  '/': `<html><head><title>Home</title></head><body>
    <h1>Acme</h1><a href="/signup">Sign up</a></body></html>`,
  '/signup': `<html><head><title>Sign up</title></head><body>
    <h1>Create account</h1>
    <p id="visits"></p>
    <form onsubmit="event.preventDefault(); document.getElementById('msg').textContent =
      document.getElementById('email').value.includes('@') ? 'Welcome' : 'Invalid email';">
      <label for="email">Email</label><input id="email" />
      <button type="submit">Sign up</button>
    </form>
    <p id="msg" role="status"></p>
    <script>
      const n = Number(localStorage.getItem('visits') || 0) + 1;
      localStorage.setItem('visits', String(n));
      document.getElementById('visits').textContent = 'Visits: ' + n;
    </script></body></html>`,
  '/admin': '<html><body><h1>Admin</h1></body></html>',
};

interface DecideCall { objective: string; history: FlowStep[]; ariaSnapshot: string }

/** Deterministic stand-in for a vision model; the browser and site are real. */
class FakeProvider implements AIProvider {
  appModelCalls: { pages: PageSummary[]; screenshots: Buffer[]; budget: AppModelBudget }[] = [];
  decideCalls: DecideCall[] = [];
  onDecide?: (call: DecideCall) => void;
  scenarioOnSignup = false;

  constructor(private appModel: AppModel | Error) {}

  async analyzePageElements(_s: Buffer, _a: string, url: string): Promise<PageElementAnalysis> {
    const onSignup = new URL(url).pathname === '/signup';
    return {
      pageDescription: `Page at ${new URL(url).pathname}`,
      elements: [],
      testScenarios: this.scenarioOnSignup && onSignup
        ? [{ name: 'Sign up', description: 'Sign up with an email', steps: [], priority: 'high', kind: 'happy' }]
        : [],
      formFlows: [],
    };
  }

  variants: Journey[] = [];
  variantCalls: string[] = [];

  async deriveVariants(flow: UserFlow): Promise<Journey[]> {
    this.variantCalls.push(flow.name);
    return this.variants;
  }

  async synthesizeAppModel(pages: PageSummary[], screenshots: Buffer[], budget: AppModelBudget): Promise<AppModel> {
    this.appModelCalls.push({ pages, screenshots, budget });
    if (this.appModel instanceof Error) throw this.appModel;
    return this.appModel;
  }

  async decideNextAction(_s: Buffer, ariaSnapshot: string, history: FlowStep[], objective: string): Promise<ActionDecision> {
    const call = { objective, history: [...history], ariaSnapshot };
    this.decideCalls.push(call);
    this.onDecide?.(call);
    const negative = objective.includes('negative');
    const step = (d: Partial<ActionDecision>): ActionDecision => ({
      action: 'done', reasoning: 'r', expectation: '', flowComplete: false, outcome: 'in_progress', observedEvidence: '', ...d,
    });
    const script = [
      step({ action: 'fill', selector: "page.getByLabel('Email')", value: negative ? 'not-an-email' : 'ada@example.com', expectation: 'email filled' }),
      step({ action: 'click', selector: "page.getByRole('button', { name: 'Sign up' })", expectation: 'result message shown' }),
    ];
    return script[history.length] ?? step({
      flowComplete: true,
      outcome: negative ? 'rejected_as_expected' : 'achieved',
      observedEvidence: negative ? 'status shows Invalid email' : 'status shows Welcome',
    });
  }

  firstSnapshotFor(objectiveFragment: string): string {
    return this.decideCalls.find((c) => c.history.length === 0 && c.objective.includes(objectiveFragment))?.ariaSnapshot ?? '';
  }
}

const VISITOR = { id: 'visitor', name: 'Visitor', description: 'New user', goals: ['Sign up'], accessLevel: 'anonymous' as const };
const signup = { personaId: 'visitor', priority: 'high' as const, startUrl: '/signup', steps: [] };

const APP_MODEL: AppModel = {
  productSummary: 'Acme signup',
  personas: [
    VISITOR,
    { id: 'admin', name: 'Admin', description: 'Operator', goals: ['Manage'], accessLevel: 'admin' },
  ],
  journeys: [
    { ...signup, name: 'Sign up', kind: 'happy', objective: 'Create an account', expectedOutcome: 'Welcome' },
    { ...signup, name: 'Bad email', kind: 'negative', objective: 'Use an invalid email', expectedOutcome: 'Invalid email' },
    { name: 'Admin task', personaId: 'admin', kind: 'happy', priority: 'high', startUrl: '/', objective: 'Do admin things', steps: [], expectedOutcome: 'Done' },
  ],
};

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    const body = PAGES[new URL(req.url ?? '/', 'http://x').pathname];
    res.writeHead(body ? 200 : 404, { 'content-type': 'text/html' });
    res.end(body ?? 'not found');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

function config(explore: DeepPartial<PlaywrightBotConfig['explore']> = {}) {
  return defineConfig({
    baseUrl,
    explore: { depth: 2, maxPages: 5, maxStepsPerFlow: 5, verification: { enabled: false }, ...explore },
    jury: { enabled: false },
  });
}

function flowByName(flows: UserFlow[], name: string): UserFlow {
  const flow = flows.find((f) => f.name === name);
  if (!flow) throw new Error(`no flow named ${name}; got ${flows.map((f) => f.name).join(', ')}`);
  return flow;
}

describe('Explorer persona journeys (real browser)', () => {
  it('builds an app model after the crawl and explores each planned journey as its persona', async () => {
    const provider = new FakeProvider(APP_MODEL);
    const explorer = new Explorer(config(), { provider });
    const planned: number[] = [];
    explorer.on('appmodel:complete', (_m: AppModel, count: number) => planned.push(count));

    const result = await explorer.explore();

    expect(result.pages.map((p) => new URL(p.url).pathname).sort()).toEqual(['/', '/signup']);
    expect(provider.appModelCalls).toHaveLength(1);
    expect(provider.appModelCalls[0].pages).toHaveLength(2);
    expect(provider.appModelCalls[0].screenshots.length).toBeGreaterThan(0);
    expect(result.appModel?.productSummary).toBe('Acme signup');
    expect(planned).toEqual([2]); // admin skipped: no auth configured
    expect(result.flows.map((f) => f.name)).toEqual(['Visitor: Sign up', 'Visitor: Bad email']);
    expect(result.flows.every((f) => f.persona?.id === 'visitor')).toBe(true);
    expect(result.flows[0].startUrl).toBe(`${baseUrl}signup`);
    expect(provider.firstSnapshotFor('Create an account')).toContain('Create account');
  });

  it('runs the negative journey with invalid input and records what the page actually showed', async () => {
    const result = await new Explorer(config(), { provider: new FakeProvider(APP_MODEL) }).explore();

    const negative = flowByName(result.flows, 'Visitor: Bad email');
    expect(negative.steps.map((s) => s.action)).toEqual(['fill', 'click']);
    expect(negative.steps[0].value).toBe('not-an-email');
    expect(negative.steps.every((s) => s.error === undefined)).toBe(true);
    expect(negative.steps[1].observed).toContain('Invalid email');
    expect(negative.finalAriaSnapshot).toContain('Invalid email');
    expect(negative.outcome).toBe('rejected_as_expected');
    expect(negative.evidence).toBe('status shows Invalid email');
    expect(negative.success).toBe(true);

    const happy = flowByName(result.flows, 'Visitor: Sign up');
    expect(happy.finalAriaSnapshot).toContain('Welcome');
    expect(happy.outcome).toBe('achieved');
    expect(happy.steps[1].expectation).toBe('result message shown');
  });

  it('feeds what each action changed back to the model in the step history', async () => {
    const provider = new FakeProvider(APP_MODEL);
    await new Explorer(config(), { provider }).explore();

    const afterSubmit = provider.decideCalls.find((c) => c.objective.includes('negative') && c.history.length === 2);
    expect(afterSubmit?.history[1].observed).toContain('Invalid email');
  });

  it('gives every journey a fresh browser session', async () => {
    const provider = new FakeProvider(APP_MODEL);
    await new Explorer(config(), { provider }).explore();

    // The crawl already visited /signup once; a shared session would show a higher count.
    expect(provider.firstSnapshotFor('Create an account')).toContain('Visits: 1');
    expect(provider.firstSnapshotFor('invalid email')).toContain('Visits: 1');
  });

  it('records a failed action as an error without corrupting the action name', async () => {
    const provider = new FakeProvider(APP_MODEL);
    const original = provider.decideNextAction.bind(provider);
    provider.decideNextAction = async (s, a, history, objective) => history.length === 0
      ? { action: 'click', selector: "page.getByRole('button', { name: 'Missing' })", reasoning: 'r', expectation: '', flowComplete: false, outcome: 'in_progress', observedEvidence: '' }
      : original(s, a, history.slice(1), objective);
    const result = await new Explorer(defineConfig({ baseUrl, browser: { timeout: 2000 }, explore: { depth: 2, maxPages: 5, maxStepsPerFlow: 5, verification: { enabled: false } }, jury: { enabled: false } }), { provider }).explore();

    const [first] = result.flows[0].steps;
    expect(first.action).toBe('click');
    expect(first.error).toBeTruthy();
  }, 90_000);

  it('drops journeys whose start URL is excluded by the crawl rules', async () => {
    const model: AppModel = {
      ...APP_MODEL,
      journeys: [
        ...APP_MODEL.journeys.slice(0, 1),
        { ...signup, name: 'Peek admin', kind: 'negative', startUrl: '/admin', objective: 'Open admin', expectedOutcome: 'Denied' },
      ],
    };
    const result = await new Explorer(config({ exclude: ['/admin'] }), { provider: new FakeProvider(model) }).explore();
    expect(result.flows.map((f) => f.name)).toEqual(['Visitor: Sign up']);
  });

  it('uses only persona journeys in persona mode, and legacy per-page flows when disabled', async () => {
    const personaProvider = new FakeProvider(APP_MODEL);
    personaProvider.scenarioOnSignup = true;
    const personaResult = await new Explorer(config(), { provider: personaProvider }).explore();
    expect(personaResult.flows.every((f) => f.persona)).toBe(true);

    const legacyProvider = new FakeProvider(APP_MODEL);
    legacyProvider.scenarioOnSignup = true;
    const legacyResult = await new Explorer(config({ personas: { enabled: false } }), { provider: legacyProvider }).explore();
    expect(legacyProvider.appModelCalls).toHaveLength(0);
    expect(legacyResult.appModel).toBeUndefined();
    expect(legacyResult.flows).toHaveLength(1);
    expect(legacyResult.flows[0].persona).toBeUndefined();
  });

  it('keeps page results and reports an error when the app model call fails', async () => {
    const explorer = new Explorer(config(), { provider: new FakeProvider(new Error('model unavailable')) });
    const errors: string[] = [];
    explorer.on('appmodel:error', (e: Error) => errors.push(e.message));

    const result = await explorer.explore();

    expect(errors).toEqual(['model unavailable']);
    expect(result.pages).toHaveLength(2);
    expect(result.appModel).toBeUndefined();
    expect(result.flows).toEqual([]);
  });

  it('isolates a journey that throws, emits flow:error, and continues', async () => {
    const provider = new FakeProvider(APP_MODEL);
    provider.onDecide = (call) => {
      if (call.objective.includes('negative')) throw new Error('model crashed');
    };
    const explorer = new Explorer(config(), { provider });
    const errors: [string, string][] = [];
    explorer.on('flow:error', (name: string, e: Error) => errors.push([name, e.message]));

    const result = await explorer.explore();

    expect(errors).toEqual([['Visitor: Bad email', 'model crashed']]);
    expect(result.flows.map((f) => f.name)).toEqual(['Visitor: Sign up']);
  });
});

describe('Explorer stop and pause during journeys (real browser)', () => {
  it('runs no journeys when stopped right after the app model is built', async () => {
    const explorer = new Explorer(config(), { provider: new FakeProvider(APP_MODEL) });
    const started: string[] = [];
    explorer.on('appmodel:complete', () => explorer.stop());
    explorer.on('flow:start', (name: string) => started.push(name));

    const result = await explorer.explore();

    expect(started).toEqual([]);
    expect(result.flows).toEqual([]);
    expect(result.appModel).toBeDefined();
  });

  it('stops between journeys', async () => {
    const explorer = new Explorer(config(), { provider: new FakeProvider(APP_MODEL) });
    explorer.on('flow:complete', () => explorer.stop());
    const result = await explorer.explore();
    expect(result.flows).toHaveLength(1);
  });

  it('stops inside a running journey and marks it stopped', async () => {
    const provider = new FakeProvider(APP_MODEL);
    const explorer = new Explorer(config(), { provider });
    provider.onDecide = (call) => {
      if (call.history.length === 1) explorer.stop();
    };
    const result = await explorer.explore();

    expect(result.flows).toHaveLength(1);
    expect(result.flows[0].outcome).toBe('stopped');
    expect(result.flows[0].success).toBe(false);
    expect(result.flows[0].steps).toHaveLength(1);
  });

  it('waits while paused and continues after resume', async () => {
    const explorer = new Explorer(config(), { provider: new FakeProvider(APP_MODEL) });
    const order: string[] = [];
    explorer.on('appmodel:complete', () => {
      explorer.pause();
      setTimeout(() => { order.push('resumed'); explorer.resume(); }, 300);
    });
    explorer.on('flow:start', () => order.push('flow:start'));

    const result = await explorer.explore();

    expect(result.flows).toHaveLength(2);
    expect(order).toEqual(['resumed', 'flow:start', 'flow:start']);
  });
});

/** Judges reject the first app model (missing negative coverage) and accept the revision. */
class AppModelJuryClient implements ModelClient {
  revisions = 0;
  constructor(private revised: AppModel) {}
  async completeText(req: CompletionRequest): Promise<string> {
    if (req.prompt.includes('independent review panel')) {
      const isRevised = req.prompt.includes('"Bad email"');
      return JSON.stringify(isRevised
        ? { score: 9, accept: true, issues: [] }
        : { score: 3, accept: false, issues: [{ severity: 'major', target: 'visitor', message: 'no negative journey' }] });
    }
    this.revisions++;
    return JSON.stringify(this.revised);
  }
}

describe('Explorer with the expert jury (real browser)', () => {
  it('builds no jury, verifier or model client when they are injected as null, even when enabled in config', async () => {
    const enabledJury = defineConfig({ baseUrl, ai: { provider: 'openai', apiKey: undefined }, explore: { depth: 2, maxPages: 5, maxStepsPerFlow: 5 } });
    expect(enabledJury.explore.verification.enabled).toBe(true);
    expect(enabledJury.jury.enabled).toBe(true);
    const explorer = new Explorer(enabledJury, { provider: new FakeProvider(APP_MODEL), panel: null, verifier: null });
    const juryEvents: string[] = [];
    explorer.on('jury:verdict', () => juryEvents.push('verdict'));
    explorer.on('jury:error', () => juryEvents.push('error'));

    const result = await explorer.explore();

    expect(juryEvents).toEqual([]);
    expect(result.flows).toHaveLength(2);
  });

  it('revises a rejected app model and explores the revised journeys', async () => {
    const happyOnly: AppModel = { ...APP_MODEL, journeys: APP_MODEL.journeys.slice(0, 1) };
    const client = new AppModelJuryClient(APP_MODEL);
    const jury = new Jury(client, [{ id: 'qa-lead', title: 'QA lead', focus: 'coverage' }], { minScore: 7, vetoOnCritical: true }, { delay: async () => {} });
    const panel = new QualityPanel(client, jury, new TestAuthor(client), { maxRevisions: 1, reviewAppModel: true, reviewTests: true });
    const explorer = new Explorer(config(), { provider: new FakeProvider(happyOnly), panel });
    const verdicts: [string, Verdict, number][] = [];
    explorer.on('jury:verdict', (subject: string, verdict: Verdict, revisions: number) => verdicts.push([subject, verdict, revisions]));

    const result = await explorer.explore();

    expect(client.revisions).toBe(1);
    expect(verdicts).toHaveLength(1);
    expect(verdicts[0][0]).toBe('app-model');
    expect(verdicts[0][1].accepted).toBe(true);
    expect(verdicts[0][2]).toBe(1);
    expect(result.appModel?.journeys.map((j) => j.name)).toContain('Bad email');
    expect(result.flows.map((f) => f.name)).toEqual(['Visitor: Sign up', 'Visitor: Bad email']);
  });

  it('keeps the unreviewed app model and reports jury:error when every judge fails', async () => {
    const failing: ModelClient = { completeText: async () => { throw new Error('judges offline'); } };
    const jury = new Jury(failing, [{ id: 'qa-lead', title: 'QA lead', focus: 'coverage' }], { minScore: 7, vetoOnCritical: true }, { delay: async () => {}, maxAttempts: 1 });
    const panel = new QualityPanel(failing, jury, new TestAuthor(failing), { maxRevisions: 1, reviewAppModel: true, reviewTests: true });
    const explorer = new Explorer(config(), { provider: new FakeProvider(APP_MODEL), panel });
    const errors: string[] = [];
    explorer.on('jury:error', (subject: string, e: Error) => errors.push(`${subject}: ${e.message}`));

    const result = await explorer.explore();

    expect(errors).toEqual([expect.stringMatching(/^app-model: All 1 judges failed/)]);
    expect(result.flows).toHaveLength(2);
  });
});

/** Verifier stand-in: records what it was asked and answers per expectation. */
class RecordingVerifier implements StepVerifier {
  inputs: VerifyInput[] = [];
  constructor(private answer: (input: VerifyInput) => StepVerdict | Error) {}
  async verify(input: VerifyInput): Promise<StepVerdict> {
    this.inputs.push(input);
    const verdict = this.answer(input);
    if (verdict instanceof Error) throw verdict;
    return verdict;
  }
}

 function happyOnlyModel(): AppModel { return { ...APP_MODEL, journeys: APP_MODEL.journeys.slice(0, 1) }; }

const withVerification = (explore: DeepPartial<PlaywrightBotConfig['explore']> = {}) =>
  config({ ...explore, verification: { enabled: true, minConfidence: 0.6, ...explore.verification } });

describe('Explorer with independent verification (real browser)', () => {
  it('confirms an outcome by comparing the page just before the last action with the final page', async () => {
    const verifier = new RecordingVerifier(() => ({ met: true, confidence: 0.9, reason: 'status visible' }));
    const result = await new Explorer(withVerification(), { provider: new FakeProvider(APP_MODEL), verifier }).explore();

    const happy = flowByName(result.flows, 'Visitor: Sign up');
    expect(happy.verified).toBe(true);
    expect(happy.success).toBe(true);
    expect(happy.outcomeVerification?.reason).toBe('status visible');
    const asked = verifier.inputs.find((i) => i.expectation === 'Welcome');
    expect(asked?.after.ariaSnapshot).toContain('Welcome');
    expect(asked?.before.ariaSnapshot).not.toContain('Welcome');
    // "before" is the filled-in form right before submitting, not the empty landing state.
    expect(asked?.before.ariaSnapshot).toContain('ada@example.com');
  });

  it('flags a negative journey the app accepted as a suspected defect, not a success', async () => {
    const provider = new FakeProvider(APP_MODEL);
    const original = provider.decideNextAction.bind(provider);
    provider.decideNextAction = async (s, a, history, objective) => {
      const d = await original(s, a, history, objective);
      return d.outcome === 'rejected_as_expected' ? { ...d, outcome: 'achieved' } : d;
    };
    const result = await new Explorer(config(), { provider }).explore();
    const negative = flowByName(result.flows, 'Visitor: Bad email');
    expect(negative.success).toBe(false);
    expect(negative.suspectedDefect).toMatch(/accepted input/);
  });

  it('verifies the objective, not the explorer\'s own evidence, when there is no expected outcome', async () => {
    const verifier = new RecordingVerifier(() => ({ met: true, confidence: 0.9, reason: 'ok' }));
    const provider = new FakeProvider(APP_MODEL);
    provider.scenarioOnSignup = true;
    await new Explorer(withVerification({ personas: { enabled: false } }), { provider, verifier }).explore();
    expect(verifier.inputs).toHaveLength(1);
    expect(verifier.inputs[0].expectation).toContain('Sign up with an email');
    expect(verifier.inputs[0].expectation).not.toContain('status shows Welcome');
  });

  it('marks a flow unsuccessful when the verifier confidently disputes it, keeping the explorer outcome visible', async () => {
    const verifier = new RecordingVerifier((i) => i.expectation === 'Invalid email'
      ? { met: false, confidence: 0.95, reason: 'no error shown' }
      : { met: true, confidence: 0.9, reason: 'ok' });
    const result = await new Explorer(withVerification(), { provider: new FakeProvider(APP_MODEL), verifier }).explore();

    const negative = flowByName(result.flows, 'Visitor: Bad email');
    expect(negative.outcome).toBe('rejected_as_expected');
    expect(negative.verified).toBe(false);
    expect(negative.success).toBe(false);
  });

  it('verifies every step when per-step verification is on', async () => {
    const verifier = new RecordingVerifier(() => ({ met: true, confidence: 0.8, reason: 'ok' }));
    const result = await new Explorer(withVerification({ verification: { steps: true } }), { provider: new FakeProvider(APP_MODEL), verifier }).explore();

    const happy = flowByName(result.flows, 'Visitor: Sign up');
    expect(happy.steps.map((s) => s.verification?.met)).toEqual([true, true]);
    expect(verifier.inputs.map((i) => i.expectation)).toContain('result message shown');
  });

  it('does not verify steps by default', async () => {
    const verifier = new RecordingVerifier(() => ({ met: true, confidence: 0.8, reason: 'ok' }));
    const result = await new Explorer(withVerification(), { provider: new FakeProvider(APP_MODEL), verifier }).explore();
    expect(result.flows.flatMap((f) => f.steps).every((s) => s.verification === undefined)).toBe(true);
    expect(verifier.inputs.map((i) => i.expectation).sort()).toEqual(['Invalid email', 'Welcome']);
  });

  it('leaves a flow unverified, not failed, when the verifier errors, and reports the error', async () => {
    const verifier = new RecordingVerifier(() => new Error('verifier offline'));
    const explorer = new Explorer(withVerification(), { provider: new FakeProvider(APP_MODEL), verifier });
    const errors: string[] = [];
    explorer.on('verify:error', (e: Error) => errors.push(e.message));
    const result = await explorer.explore();
    const happy = flowByName(result.flows, 'Visitor: Sign up');
    expect(happy.success).toBe(true);
    expect(happy.verified).toBeUndefined();
    expect(errors).toContain('verifier offline');
  });

  it('does not verify a step whose action failed', async () => {
    const verifier = new RecordingVerifier(() => ({ met: true, confidence: 0.8, reason: 'ok' }));
    const provider = new FakeProvider(happyOnlyModel());
    const original = provider.decideNextAction.bind(provider);
    provider.decideNextAction = async (s, a, history, objective) => history.length === 0
      ? { action: 'click', selector: "page.getByRole('button', { name: 'Missing' })", reasoning: 'r', expectation: 'never happens', flowComplete: false, outcome: 'in_progress', observedEvidence: '' }
      : original(s, a, history.slice(1), objective);
    const cfg = defineConfig({ baseUrl, browser: { timeout: 1000 }, jury: { enabled: false }, explore: { depth: 2, maxPages: 5, maxStepsPerFlow: 5, verification: { enabled: true, steps: true } } });
    const result = await new Explorer(cfg, { provider, verifier }).explore();
    expect(result.flows[0].steps[0].error).toBeTruthy();
    expect(result.flows[0].steps[0].verification).toBeUndefined();
    expect(verifier.inputs.map((i) => i.expectation)).not.toContain('never happens');
  });
});

describe('Explorer edge variants (real browser)', () => {
  const emptyEmail: Journey = {
    name: 'Empty email', personaId: 'anyone', kind: 'negative', priority: 'high', startUrl: '',
    objective: 'Submit with an empty email', steps: [], expectedOutcome: 'Invalid email', change: 'leave Email empty',
  };

  it('only derives variants from happy journeys that succeeded', async () => {
    const provider = new FakeProvider(APP_MODEL);
    provider.variants = [emptyEmail];
    await new Explorer(config({ personas: { maxVariantsPerJourney: 1 } }), { provider }).explore();
    expect(provider.variantCalls).toEqual(['Visitor: Sign up']);

    const blocked = new FakeProvider(happyOnly);
    blocked.variants = [emptyEmail];
    const original = blocked.decideNextAction.bind(blocked);
    blocked.decideNextAction = async (s, a, h, o) => { const d = await original(s, a, h, o); return d.flowComplete ? { ...d, outcome: 'blocked' } : d; };
    await new Explorer(config({ personas: { maxVariantsPerJourney: 1 } }), { provider: blocked }).explore();
    expect(blocked.variantCalls).toEqual([]);
  });

  it('reports variants:error and keeps the base flows when deriving variants fails', async () => {
    const provider = new FakeProvider(happyOnly);
    provider.deriveVariants = async () => { throw new Error('variants down'); };
    const explorer = new Explorer(config({ personas: { maxVariantsPerJourney: 1 } }), { provider });
    const errors: [string, string][] = [];
    explorer.on('variants:error', (source: string, e: Error) => errors.push([source, e.message]));
    const result = await explorer.explore();
    expect(errors).toEqual([['Visitor: Sign up', 'variants down']]);
    expect(result.flows.map((f) => f.name)).toEqual(['Visitor: Sign up']);
  });

  it('runs no variant when stopped while deriving variants', async () => {
    const provider = new FakeProvider(happyOnly);
    provider.variants = [emptyEmail];
    const explorer = new Explorer(config({ personas: { maxVariantsPerJourney: 1 } }), { provider });
    const original = provider.deriveVariants.bind(provider);
    provider.deriveVariants = async (flow) => { explorer.stop(); return original(flow); };
    const starts: string[] = [];
    explorer.on('flow:start', (n: string) => starts.push(n));
    await explorer.explore();
    expect(starts).toEqual(['Visitor: Sign up']);
  });
  const happyOnly: AppModel = { ...APP_MODEL, journeys: APP_MODEL.journeys.slice(0, 1) };

  it('derives variants from a successful happy journey and explores them as the same persona', async () => {
    const provider = new FakeProvider(happyOnly);
    provider.variants = [emptyEmail];
    const result = await new Explorer(config({ personas: { maxVariantsPerJourney: 1 } }), { provider }).explore();

    expect(provider.variantCalls).toEqual(['Visitor: Sign up']);
    const variant = flowByName(result.flows, 'Visitor: Empty email');
    expect(variant.journey?.derivedFrom).toBe('Sign up');
    expect(variant.journey?.personaId).toBe('visitor');
    expect(variant.startUrl).toBe(`${baseUrl}signup`);
    expect(variant.persona?.id).toBe('visitor');
  });

  it('does not derive variants from a journey the verifier disputed, or when disabled', async () => {
    const disputed = new FakeProvider(happyOnly);
    disputed.variants = [emptyEmail];
    const verifier = new RecordingVerifier(() => ({ met: false, confidence: 0.9, reason: 'nope' }));
    await new Explorer(withVerification({ personas: { maxVariantsPerJourney: 1 } }), { provider: disputed, verifier }).explore();
    expect(disputed.variantCalls).toEqual([]);

    const off = new FakeProvider(happyOnly);
    off.variants = [emptyEmail];
    const result = await new Explorer(config({ personas: { maxVariantsPerJourney: 0 } }), { provider: off }).explore();
    expect(off.variantCalls).toEqual([]);
    expect(result.flows).toHaveLength(1);
  });
});
