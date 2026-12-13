import { describe, it, expect } from 'vitest';
import { buildAppModelPrompt } from '../ai/prompts/app-model.js';
import { buildTestGenerationPrompt } from '../ai/prompts/test-generation.js';
import { buildElementDiscoveryPrompt } from '../ai/prompts/element-discovery.js';
import { buildFlowDiscoveryPrompt } from '../ai/prompts/flow-discovery.js';
import { buildVariantPrompt } from '../ai/prompts/variants.js';
import type { FlowStep, Journey, PageSummary, Persona, UserFlow } from '../ai/provider.js';

const persona: Persona = {
  id: 'shopper',
  name: 'Bargain Shopper',
  description: 'Looks for deals',
  goals: ['Buy cheaply'],
  accessLevel: 'anonymous',
};

const journey: Journey = {
  name: 'Checkout with expired card',
  personaId: 'shopper',
  kind: 'negative',
  priority: 'high',
  startUrl: 'https://shop.example.com/cart',
  objective: 'Pay with an expired card',
  steps: ['Open cart', 'Pay'],
  expectedOutcome: 'Card expired error is shown',
};

const flow: UserFlow = {
  name: 'Checkout',
  startUrl: 'https://shop.example.com/cart',
  endUrl: 'https://shop.example.com/cart',
  success: true,
  steps: [{
    action: 'click',
    selector: "page.getByRole('button', { name: 'Pay' })",
    reasoning: 'Submit payment',
    expectation: 'An error banner appears',
    url: 'https://shop.example.com/cart',
    timestamp: 0,
  }],
};

const summary: PageSummary = {
  url: 'https://shop.example.com/',
  title: 'Shop',
  pageDescription: 'Storefront',
  elements: ["link \"Cart\" → page.getByRole('link', { name: 'Cart' })"],
  forms: ["Newsletter: Email (email) → page.getByRole('button', { name: 'Subscribe' })"],
  scenarios: ['[happy] Browse'],
};

describe('buildAppModelPrompt', () => {
  const prompt = buildAppModelPrompt([summary], { maxPersonas: 3, maxJourneysPerPersona: 4, hasAuth: false });

  it('includes every page summary with element locators and forms', () => {
    expect(prompt).toContain('https://shop.example.com/');
    expect(prompt).toContain('Storefront');
    expect(prompt).toContain("page.getByRole('link', { name: 'Cart' })");
    expect(prompt).toContain('Newsletter: Email (email)');
  });

  it('states the persona and journey budget', () => {
    expect(prompt).toContain('up to 3 distinct personas');
    expect(prompt).toContain('up to 4 user journeys');
    const other = buildAppModelPrompt([summary], { maxPersonas: 7, maxJourneysPerPersona: 9, hasAuth: false });
    expect(other).toContain('up to 7 distinct personas');
    expect(other).toContain('up to 9 user journeys');
  });

  it('defines each journey kind', () => {
    expect(prompt).toContain('- "happy":');
    expect(prompt).toContain('- "edge":');
    expect(prompt).toContain('- "negative":');
  });

  it('restricts personas to anonymous users when sign-in is not available', () => {
    expect(prompt).toMatch(/sign-in is not available/i);
    expect(buildAppModelPrompt([summary], { maxPersonas: 3, maxJourneysPerPersona: 4, hasAuth: true })).not.toMatch(/sign-in is not available/i);
  });

  it('includes the per-page scenario ideas', () => {
    expect(prompt).toContain('[happy] Browse');
  });

  it('forbids irreversible journeys and asks for a negative journey per form', () => {
    expect(prompt).toMatch(/never plan irreversible actions/i);
    expect(prompt).toMatch(/at least one negative journey for every form/i);
  });

  it('asks for assertable expected outcomes', () => {
    expect(prompt).toMatch(/assertable/i);
  });
});

describe('buildFlowDiscoveryPrompt', () => {
  const objective = 'Act as "Visitor". Journey (negative path): Use an invalid email';
  const history: FlowStep[] = [
    { action: 'fill', selector: "page.getByLabel('Email')", value: 'bad', reasoning: 'r', url: '/s', timestamp: 0, observed: 'No visible change' },
    { action: 'click', selector: "page.getByRole('button')", reasoning: 'r', url: '/s', timestamp: 0, error: 'Timeout 10000ms exceeded', observed: 'New on page: status: Invalid email' },
  ];
  const prompt = buildFlowDiscoveryPrompt('- heading "Sign up"', history, objective);

  it('places the objective after the accessibility tree', () => {
    expect(prompt.lastIndexOf(objective)).toBeGreaterThan(prompt.indexOf('- heading "Sign up"'));
  });

  it('reports what each step changed and which steps failed', () => {
    expect(prompt).toContain('Observed: New on page: status: Invalid email');
    expect(prompt).toContain('FAILED: Timeout 10000ms exceeded');
  });

  it('keeps the model on the objective and defines when negative journeys are done', () => {
    expect(prompt).toMatch(/pursue only the objective/i);
    expect(prompt).toMatch(/do not correct/i);
    expect(prompt).not.toMatch(/prefer exploring new functionality/i);
  });

  it('only counts errors caused by the explorer\'s own input', () => {
    expect(prompt).toMatch(/caused by your input/i);
    expect(prompt).toMatch(/after you have submitted/i);
  });

  it('asks for an outcome and evidence', () => {
    expect(prompt).toContain('"outcome"');
    expect(prompt).toContain('rejected_as_expected');
    expect(prompt).toContain('"observedEvidence"');
  });

  it('asks for unique, reserved-domain test data', () => {
    expect(prompt).toContain('example.com');
    expect(prompt).toMatch(/unique/i);
  });

  it('truncates very long accessibility trees', () => {
    const huge = '- text: lorem ipsum\n'.repeat(5000);
    expect(buildFlowDiscoveryPrompt(huge, [], objective).length).toBeLessThan(20_000);
  });
});

describe('buildTestGenerationPrompt for pages', () => {
  const page = {
    url: 'https://x.test/signup', title: 'Sign up', screenshot: Buffer.from(''), ariaSnapshot: '- heading "Create your account"', timestamp: 0,
    elementAnalysis: {
      pageDescription: 'Signup',
      elements: [],
      testScenarios: [{ name: 'Rejects bad email', description: '', steps: [], priority: 'high' as const, kind: 'negative' as const }],
      formFlows: [],
    },
  };
  const prompt = buildTestGenerationPrompt(page);

  it('includes the observed accessibility tree and the grounding rule', () => {
    expect(prompt).toContain('- heading "Create your account"');
    expect(prompt).toMatch(/assert only on text, roles and URLs that appear in the observed/i);
  });

  it('marks unexecuted negative and edge scenarios as test.fixme', () => {
    expect(prompt).toMatch(/negative or edge scenarios.*test\.fixme/is);
  });
});

describe('buildElementDiscoveryPrompt', () => {
  it('asks the model to tag scenario kinds', () => {
    expect(buildElementDiscoveryPrompt('', 'https://x.test/')).toContain('"kind": "happy|edge|negative"');
  });
});

describe('buildTestGenerationPrompt for flows', () => {
  it('includes recorded step expectations', () => {
    expect(buildTestGenerationPrompt(flow)).toContain('An error banner appears');
  });

  it('includes persona and journey context when present', () => {
    const prompt = buildTestGenerationPrompt({ ...flow, persona, journey });
    expect(prompt).toContain('Bargain Shopper');
    expect(prompt).toContain('Card expired error is shown');
    expect(prompt).toContain('negative');
  });

  it('tells negative journeys to assert the failure handling, not success', () => {
    const prompt = buildTestGenerationPrompt({ ...flow, persona, journey });
    expect(prompt).toMatch(/assert.*error/i);
  });

  it('gives concrete guidance for each kind', () => {
    const forKind = (kind: Journey['kind']) => buildTestGenerationPrompt({ ...flow, persona, journey: { ...journey, kind } });
    expect(forKind('negative')).toContain('Do NOT assert success');
    expect(forKind('happy')).toContain('happy path');
    expect(forKind('happy')).not.toContain('Do NOT assert success');
    expect(forKind('edge')).toMatch(/edge case.*(count|empty|disabled)/i);
    expect(forKind('happy')).toContain('test.describe(');
  });

  it('grounds assertions in the observed final page state', () => {
    const prompt = buildTestGenerationPrompt({
      ...flow, persona, journey,
      finalAriaSnapshot: '- status: Your card has expired',
      outcome: 'rejected_as_expected',
      evidence: 'status reads Your card has expired',
    });
    expect(prompt).toContain('- status: Your card has expired');
    expect(prompt).toContain('rejected_as_expected');
    expect(prompt).toContain('status reads Your card has expired');
    expect(prompt).toMatch(/assert only on text, roles and URLs that appear in the observed/i);
    expect(prompt).toContain('test.fixme');
  });

  it('includes failed steps and what each step changed', () => {
    const prompt = buildTestGenerationPrompt({
      ...flow,
      steps: [{ ...flow.steps[0], error: 'element not found', observed: 'URL changed to /done' }],
    });
    expect(prompt).toContain('element not found');
    expect(prompt).toContain('URL changed to /done');
  });

  it('includes independent verification results and quarantines disputed outcomes', () => {
    const prompt = buildTestGenerationPrompt({
      ...flow, outcome: 'achieved', verified: false,
      outcomeVerification: { met: false, confidence: 0.9, reason: 'no confirmation message visible' },
      steps: [{ ...flow.steps[0], verification: { met: true, confidence: 0.8, reason: 'banner shown' } }],
    });
    expect(prompt).toContain('no confirmation message visible');
    expect(prompt).toContain('Independently verified after step: yes (banner shown)');
    expect(prompt).toMatch(/verifier disputed.*test\.fixme/is);
  });

  it('quarantines flows with a suspected app defect', () => {
    const prompt = buildTestGenerationPrompt({ ...flow, suspectedDefect: 'the app accepted an invalid email' });
    expect(prompt).toContain('the app accepted an invalid email');
    expect(prompt).toMatch(/suspected app defect.*test\.fixme/is);
  });

  it('asks for runtime-unique values instead of hardcoded ones', () => {
    expect(buildTestGenerationPrompt(flow)).toContain('Date.now()');
  });

  it('omits persona context for legacy flows', () => {
    expect(buildTestGenerationPrompt(flow)).not.toContain('Persona');
  });
});

describe('buildVariantPrompt', () => {
  const happy: UserFlow = {
    ...flow, name: 'Bargain Shopper: Checkout', persona, journey: { ...journey, kind: 'happy', name: 'Checkout' },
    steps: [
      { action: 'fill', selector: "page.getByLabel('Card number')", value: '4242424242424242', reasoning: 'r', url: '/cart', timestamp: 0 },
      { action: 'click', selector: "page.getByRole('button', { name: 'Apply coupon' })", reasoning: 'r', url: '/cart', timestamp: 0, error: 'not found' },
    ],
  };
  const prompt = buildVariantPrompt(happy, 2, [{ name: 'Expired card', objective: 'Pay with an expired card' }]);

  it('lists existing journeys so the model does not repeat them', () => {
    expect(prompt).toContain('Expired card');
    expect(prompt).toMatch(/do not repeat/i);
  });

  it('shows failed steps as failed instead of hiding them', () => {
    expect(prompt).toContain('Apply coupon');
    expect(prompt).toMatch(/FAILED/);
  });

  it('asks each variant to name its single change', () => {
    expect(prompt).toContain('"change"');
  });

  it('shows the recorded successful steps and the persona', () => {
    expect(prompt).toContain("page.getByLabel('Card number')");
    expect(prompt).toContain('4242424242424242');
    expect(prompt).toContain('Bargain Shopper');
  });

  it('asks for up to N edge or negative variants that change one thing', () => {
    expect(prompt).toContain('up to 2');
    expect(prompt).toMatch(/change exactly one/i);
    expect(prompt).toContain('"journeys"');
    expect(prompt).not.toMatch(/"kind": "happy/);
  });
});
