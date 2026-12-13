import { describe, it, expect } from 'vitest';
import { QualityPanel, annotateRejectedTest } from '../review/quality-panel.js';
import { describeTestContext } from '../codegen/test-context.js';
import { TestAuthor } from '../codegen/test-author.js';
import { Jury, BUILT_IN_JUDGES } from '../judge/jury.js';
import type { Verdict } from '../judge/jury.js';
import { buildJudgePrompt, buildTestRevisionPrompt } from '../judge/prompts.js';
import type { CompletionRequest, ModelClient } from '../ai/model-client.js';
import type { AppModel, PageAnalysis, PageSummary, UserFlow } from '../ai/provider.js';

/** Routes requests: judge prompts get critiques by round; revision prompts get revised content. */
class PanelClient implements ModelClient {
  judgeCalls = 0;
  revisionPrompts: string[] = [];
  constructor(private scoresByRound: number[], private revised: string) {}
  async completeText(req: CompletionRequest): Promise<string> {
    if (req.prompt.includes('independent review panel')) {
      const round = Math.floor(this.judgeCalls++ / 2);
      const score = this.scoresByRound[Math.min(round, this.scoresByRound.length - 1)];
      return JSON.stringify({ score, accept: score >= 7, issues: score >= 7 ? [] : [{ severity: 'major', target: 'overall', message: `weak (round ${round})` }] });
    }
    this.revisionPrompts.push(req.prompt);
    return this.revised;
  }
}

const judges = [
  { id: 'qa-lead', title: 'QA lead', focus: 'coverage' },
  { id: 'ux', title: 'UX researcher', focus: 'users' },
];
const panel = (client: ModelClient, maxRevisions = 1) => new QualityPanel(
  client,
  new Jury(client, judges, { minScore: 7, vetoOnCritical: true }, { delay: async () => {} }),
  new TestAuthor(client, { delay: async () => {} }),
  { maxRevisions, reviewAppModel: true, reviewTests: true, minScore: 7 },
);

const appModel: AppModel = {
  productSummary: 'Acme',
  personas: [{ id: 'visitor', name: 'Visitor', description: '', goals: [], accessLevel: 'anonymous' }],
  journeys: [],
};
const pages: PageSummary[] = [{ url: 'https://x.test/', title: 'Home', pageDescription: 'Home', elements: [], forms: [], scenarios: [] }];
const budget = { maxPersonas: 3, maxJourneysPerPersona: 4, hasAuth: false };

const flow: UserFlow = {
  name: 'Visitor: Bad email', startUrl: 'https://x.test/signup', endUrl: 'https://x.test/signup', success: true,
  outcome: 'rejected_as_expected', evidence: 'status shows Invalid email', finalAriaSnapshot: '- status: Invalid email',
  steps: [{ action: 'fill', selector: "page.getByLabel('Email')", value: 'bad', reasoning: 'r', url: 'https://x.test/signup', timestamp: 0 }],
  persona: appModel.personas[0],
  journey: { name: 'Bad email', personaId: 'visitor', kind: 'negative', priority: 'high', startUrl: '/signup', objective: 'Use a bad email', steps: [], expectedOutcome: 'Invalid email' },
};

describe('judge prompts', () => {
  const testArtifact = { kind: 'test' as const, code: 'const marker = 1;', context: 'ctx-marker', origin: 'flow' as const, hasInput: true };

  it('frames the judge with its title and focus and includes the artifact and context', () => {
    const prompt = buildJudgePrompt(judges[0], testArtifact);
    expect(prompt).toContain('QA lead');
    expect(prompt).toContain('coverage');
    expect(prompt).toContain('const marker = 1;');
    expect(prompt).toContain('ctx-marker');
    for (const field of ['"score"', '"accept"', '"issues"', '"severity"', '"target"']) expect(prompt).toContain(field);
  });

  it('makes unobserved assertions a critical defect and routes coverage requests to coverage-gap', () => {
    const prompt = buildJudgePrompt(judges[0], testArtifact);
    expect(prompt).toMatch(/not present in the observed .* is a critical defect/i);
    expect(prompt).toContain('coverage-gap');
  });

  it('asks for issues and a checklist before the score', () => {
    const prompt = buildJudgePrompt(judges[0], testArtifact);
    expect(prompt.indexOf('"issues"')).toBeLessThan(prompt.indexOf('"score"'));
    expect(prompt).toMatch(/checklist/i);
  });

  it('asks app-model judges to check journey steps against the element list and name journeys verbatim', () => {
    const prompt = buildJudgePrompt(judges[0], { kind: 'app-model', appModel, context: 'ctx' });
    expect(prompt).toMatch(/control that is not in the element list/i);
    expect(prompt).toMatch(/exact journey name/i);
  });

  it('leaves coverage-gap requests out of revision prompts', () => {
    const verdict: Verdict = {
      accepted: false, averageScore: 4.5, vetoed: false, acceptVotes: 0, critiques: [], failedJudges: [],
      issues: [
        { severity: 'major', judge: 'qa', target: 'overall', message: 'missing toHaveURL check' },
        { severity: 'minor', judge: 'a11y', target: 'coverage-gap', message: 'add a keyboard-only journey' },
      ],
    };
    const prompt = buildTestRevisionPrompt('code', verdict, 'ctx');
    expect(prompt).toContain('missing toHaveURL check');
    expect(prompt).not.toContain('keyboard-only journey');
  });

  it('puts the score and every issue into the revision prompt', () => {
    const verdict: Verdict = {
      accepted: false, averageScore: 4.5, vetoed: false, acceptVotes: 0, critiques: [], failedJudges: [],
      issues: [{ severity: 'critical', judge: 'security', target: 'line 3', message: 'hardcoded password', suggestion: 'use env var' }],
    };
    const prompt = buildTestRevisionPrompt('code', verdict, 'ctx');
    expect(prompt).toContain('4.5/10');
    expect(prompt).toContain('[critical] (security, line 3) hardcoded password → use env var');
  });
});

describe('QualityPanel.reviewAppModel', () => {
  it('keeps an accepted app model without revising', async () => {
    const client = new PanelClient([8], '{}');
    const result = await panel(client).reviewAppModel(appModel, pages, budget);
    expect(result.value).toBe(appModel);
    expect(result.revisions).toBe(0);
    expect(client.revisionPrompts).toEqual([]);
  });

  it('shows app-model judges the element lists and screenshots the generator saw', async () => {
    const requests: CompletionRequest[] = [];
    const client: ModelClient = { completeText: async (req) => { requests.push(req); return JSON.stringify({ score: 9, accept: true, issues: [] }); } };
    const richPages: PageSummary[] = [{ ...pages[0], elements: ["button \"Pay\" → page.getByRole('button', { name: 'Pay' })"], forms: ['Checkout: Card (text) → submit'] }];
    const shot = Buffer.from('png');
    await panel(client).reviewAppModel(appModel, richPages, budget, [shot]);
    expect(requests[0].prompt).toContain("page.getByRole('button', { name: 'Pay' })");
    expect(requests[0].prompt).toContain('Checkout: Card (text)');
    expect(requests[0].images).toEqual([shot]);
  });

  it('asks app-model revisions to change only what the issues target', async () => {
    const revised = { ...appModel, productSummary: 'Acme (revised)' };
    const client = new PanelClient([4, 8], JSON.stringify(revised));
    await panel(client).reviewAppModel(appModel, pages, budget);
    expect(client.revisionPrompts[0]).toMatch(/copy every other persona and journey unchanged/i);
  });

  it('revises a rejected app model with the jury feedback', async () => {
    const revised = { ...appModel, productSummary: 'Acme (revised)' };
    const client = new PanelClient([4, 8], JSON.stringify(revised));
    const result = await panel(client).reviewAppModel(appModel, pages, budget);
    expect(result.value.productSummary).toBe('Acme (revised)');
    expect(result.verdict.accepted).toBe(true);
    expect(client.revisionPrompts[0]).toContain('weak (round 0)');
  });
});

describe('QualityPanel.reviewTest', () => {
  it('revises a rejected test, keeps the Playwright import, and reports the verdict', async () => {
    const client = new PanelClient([3, 9], "```ts\ntest('better', async () => {});\n```");
    const result = await panel(client).reviewTest("test('weak', async () => {});", flow);
    expect(result.value).toContain("test('better'");
    expect(result.value).toContain("from '@playwright/test'");
    expect(result.verdict.accepted).toBe(true);
    expect(result.revisions).toBe(1);
  });

  it('annotates a test the jury still rejects after the revision budget', async () => {
    const client = new PanelClient([3, 4], "test('still weak', async () => {});");
    const result = await panel(client).reviewTest("test('weak', async () => {});", flow);
    expect(result.verdict.accepted).toBe(false);
    expect(result.value.startsWith('// playwright-bot jury: NOT ACCEPTED')).toBe(true);
    expect(result.value).toContain('weak (round');
  });
});

describe('QualityPanel.reviewTest judge selection', () => {
  it('describes whether the test enters input so input-only judges can be skipped', async () => {
    const asked: string[] = [];
    const client: ModelClient = {
      completeText: async (req) => {
        asked.push(req.prompt.includes('Security engineer') ? 'security' : 'qa');
        return JSON.stringify({ score: 9, accept: true, issues: [] });
      },
    };
    const securityAndQa = new QualityPanel(
      client,
      new Jury(client, [{ id: 'qa-lead', title: 'QA lead', focus: 'x' }, BUILT_IN_JUDGES.security], { minScore: 7, vetoOnCritical: true }, { delay: async () => {} }),
      new TestAuthor(client),
      { maxRevisions: 0, reviewAppModel: true, reviewTests: true },
    );
    await securityAndQa.reviewTest("test('a', async () => {});", { ...flow, steps: [{ ...flow.steps[0], action: 'click' }] });
    expect(asked).toEqual(['qa']);
    asked.length = 0;
    await securityAndQa.reviewTest("test('a', async () => {});", flow);
    expect(asked.sort()).toEqual(['qa', 'security']);
  });
});

describe('QualityPanel.reviewTest vetoes', () => {
  class VetoClient implements ModelClient {
    async completeText(req: CompletionRequest): Promise<string> {
      if (req.prompt.includes('independent review panel')) {
        return JSON.stringify({ score: 8, accept: false, issues: [{ severity: 'critical', target: 'overall', message: 'asserts text never observed' }] });
      }
      return "test('revised', async () => {});";
    }
  }

  it('quarantines a vetoed test with test.fixme so it cannot fail CI', async () => {
    const result = await panel(new VetoClient()).reviewTest("test('weak', async () => {});", flow);
    expect(result.verdict.vetoed).toBe(true);
    expect(result.value).toContain("test.fixme('revised'");
    expect(result.value).toContain('asserts text never observed');
  });

  it('surfaces a failed revision on the result and in the annotation', async () => {
    const failing: ModelClient = {
      completeText: async (req) => {
        if (req.prompt.includes('independent review panel')) return JSON.stringify({ score: 3, accept: false, issues: [] });
        throw new Error('author offline');
      },
    };
    const result = await new QualityPanel(
      failing,
      new Jury(failing, judges, { minScore: 7, vetoOnCritical: true }, { delay: async () => {} }),
      new TestAuthor(failing, { delay: async () => {}, maxAttempts: 1 }),
      { maxRevisions: 1, reviewAppModel: true, reviewTests: true },
    ).reviewTest("test('weak', async () => {});", flow);
    expect(result.revisions).toBe(0);
    expect(result.revisionError).toBe('author offline');
    expect(result.value).toContain('revision failed: author offline');
  });
});

describe('describeTestContext', () => {
  it('describes a persona flow with its observed outcome and final page', () => {
    const ctx = describeTestContext(flow);
    expect(ctx).toContain('Visitor');
    expect(ctx).toContain('negative');
    expect(ctx).toContain('rejected_as_expected');
    expect(ctx).toContain('- status: Invalid email');
    expect(ctx).toContain("page.getByLabel('Email')");
  });

  it('describes a page test with its URL and elements', () => {
    const page: PageAnalysis = {
      url: 'https://x.test/', title: 'Home', screenshot: Buffer.from(''), ariaSnapshot: '- heading "Home"', timestamp: 0,
      elementAnalysis: { pageDescription: 'Landing', elements: [{ type: 'link', label: 'Cart', locator: "page.getByRole('link', { name: 'Cart' })", locatorStrategy: 'getByRole', description: '' }], testScenarios: [], formFlows: [] },
    };
    const ctx = describeTestContext(page);
    expect(ctx).toContain('https://x.test/');
    expect(ctx).toContain("page.getByRole('link', { name: 'Cart' })");
    expect(ctx).toContain('- heading "Home"');
  });
});

describe('annotateRejectedTest line safety', () => {
  it('keeps every line of issue text inside comments, whatever line terminator it uses', () => {
    const verdict: Verdict = {
      accepted: false, averageScore: 5, vetoed: false, acceptVotes: 0, critiques: [], failedJudges: [],
      issues: [{ severity: 'major', judge: 'qa', target: '', message: 'a\rhack1()\u2028hack2()\u2029hack3()\nhack4()' }],
    };
    const out = annotateRejectedTest('// body', verdict, 7);
    const header = out.slice(0, out.indexOf('// body'));
    for (const line of header.split(/\r\n|[\r\n\u2028\u2029]/)) {
      expect(line === '' || line.startsWith('//')).toBe(true);
    }
  });
});

describe('annotateRejectedTest', () => {
  it('prepends a comment header with the score and issues', () => {
    const verdict: Verdict = {
      accepted: false, averageScore: 5, vetoed: true, acceptVotes: 0, critiques: [], failedJudges: [],
      issues: [{ severity: 'critical', judge: 'security', target: '', message: 'deletes the account' }],
    };
    const out = annotateRejectedTest("test('a', async () => {});", verdict, 7);
    expect(out.split('\n')[0]).toBe('// playwright-bot jury: NOT ACCEPTED (average 5.0/10, minimum 7, vetoed by a critical issue; marked test.fixme)');
    expect(out).toContain('// - [critical] (security) deletes the account');
    expect(out.endsWith("test('a', async () => {});")).toBe(true);
  });
});
