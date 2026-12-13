import { describe, it, expect } from 'vitest';
import {
  acceptVariants,
  planJourneys,
  summarizePages,
  selectRepresentativeScreenshots,
  buildJourneyObjective,
  flowFilePath,
} from '../explorer/app-model.js';
import type { JourneyPlanOptions } from '../explorer/app-model.js';
import { AppModelSchema, TestScenarioSchema } from '../ai/provider.js';
import type { AppModel, Journey, PageAnalysis, Persona, UserFlow } from '../ai/provider.js';

function persona(overrides: Partial<Persona> = {}): Persona {
  return {
    id: 'shopper',
    name: 'Shopper',
    description: 'Browses and buys products',
    goals: ['Buy a product'],
    accessLevel: 'anonymous',
    ...overrides,
  };
}

function journey(overrides: Partial<Journey> = {}): Journey {
  return {
    name: 'Checkout',
    personaId: 'shopper',
    kind: 'happy',
    priority: 'high',
    startUrl: '/',
    objective: 'Buy a product',
    steps: ['Add to cart', 'Checkout'],
    expectedOutcome: 'Order confirmation shown',
    ...overrides,
  };
}

const baseOptions: JourneyPlanOptions = {
  maxPersonas: 3,
  maxJourneysPerPersona: 4,
  kinds: ['happy', 'edge', 'negative'],
  hasAuth: false,
  baseUrl: 'https://shop.example.com/',
};

function page(url: string, elementCount: number): PageAnalysis {
  return {
    url,
    title: `Title of ${url}`,
    screenshot: Buffer.from(url),
    ariaSnapshot: '',
    timestamp: 0,
    elementAnalysis: {
      pageDescription: `Description of ${url}`,
      elements: Array.from({ length: elementCount }, (_, i) => ({
        type: 'button' as const,
        label: `Button ${i}`,
        locator: `page.getByRole('button', { name: 'Button ${i}' })`,
        locatorStrategy: 'getByRole' as const,
        description: '',
      })),
      testScenarios: [
        { name: 'Scenario A', description: '', steps: [], priority: 'high', kind: 'edge' },
      ],
      formFlows: [],
    },
  };
}

describe('schemas', () => {
  it('defaults scenario kind to happy so older reports still parse', () => {
    const parsed = TestScenarioSchema.parse({ name: 'x', description: 'y', steps: [], priority: 'low' });
    expect(parsed.kind).toBe('happy');
  });

  it('rejects an app model with no personas', () => {
    expect(() => AppModelSchema.parse({ productSummary: 'x', personas: [], journeys: [] })).toThrow();
  });

});

describe('planJourneys', () => {
  it('pairs each journey with its persona', () => {
    const model: AppModel = { productSummary: '', personas: [persona()], journeys: [journey()] };
    const planned = planJourneys(model, baseOptions);
    expect(planned).toHaveLength(1);
    expect(planned[0].persona.id).toBe('shopper');
    expect(planned[0].journey.name).toBe('Checkout');
  });

  it('returns nothing for an app model with no journeys', () => {
    const model: AppModel = { productSummary: '', personas: [persona()], journeys: [] };
    expect(planJourneys(model, baseOptions)).toEqual([]);
  });

  it('matches journeys that reference a persona by name instead of id', () => {
    const model: AppModel = {
      productSummary: '',
      personas: [persona({ id: 'bargain-shopper', name: 'Bargain Shopper' })],
      journeys: [journey({ personaId: 'Bargain Shopper' })],
    };
    expect(planJourneys(model, baseOptions)).toHaveLength(1);
  });

  it('drops journeys that reference an unknown persona', () => {
    const model: AppModel = {
      productSummary: '',
      personas: [persona()],
      journeys: [journey(), journey({ name: 'Ghost', personaId: 'ghost' })],
    };
    expect(planJourneys(model, baseOptions).map((p) => p.journey.name)).toEqual(['Checkout']);
  });

  it('skips personas that need auth when no auth is configured', () => {
    const model: AppModel = {
      productSummary: '',
      personas: [persona(), persona({ id: 'admin', accessLevel: 'admin' }), persona({ id: 'member', accessLevel: 'authenticated' })],
      journeys: [journey(), journey({ personaId: 'admin' }), journey({ personaId: 'member' })],
    };
    expect(planJourneys(model, baseOptions).map((p) => p.persona.id)).toEqual(['shopper']);
  });

  it('keeps personas that need auth when auth is configured', () => {
    const model: AppModel = {
      productSummary: '',
      personas: [persona(), persona({ id: 'admin', accessLevel: 'admin' })],
      journeys: [journey(), journey({ personaId: 'admin' })],
    };
    const planned = planJourneys(model, { ...baseOptions, hasAuth: true });
    expect(planned.map((p) => p.persona.id)).toEqual(['shopper', 'admin']);
  });

  it('caps eligible personas at maxPersonas, counting only eligible ones', () => {
    const model: AppModel = {
      productSummary: '',
      personas: [
        persona({ id: 'admin', accessLevel: 'admin' }),
        persona({ id: 'a' }),
        persona({ id: 'b' }),
        persona({ id: 'c' }),
      ],
      journeys: ['admin', 'a', 'b', 'c'].map((id) => journey({ personaId: id })),
    };
    const planned = planJourneys(model, { ...baseOptions, maxPersonas: 2 });
    expect(planned.map((p) => p.persona.id)).toEqual(['a', 'b']);
  });

  it('filters out kinds that are not enabled', () => {
    const model: AppModel = {
      productSummary: '',
      personas: [persona()],
      journeys: [journey(), journey({ name: 'Bad card', kind: 'negative' })],
    };
    const planned = planJourneys(model, { ...baseOptions, kinds: ['negative'] });
    expect(planned.map((p) => p.journey.name)).toEqual(['Bad card']);
  });

  it('round-robins across kinds so a small budget still covers edge and negative cases', () => {
    const model: AppModel = {
      productSummary: '',
      personas: [persona()],
      journeys: [
        journey({ name: 'H1' }),
        journey({ name: 'H2' }),
        journey({ name: 'H3' }),
        journey({ name: 'E1', kind: 'edge' }),
        journey({ name: 'N1', kind: 'negative' }),
      ],
    };
    const planned = planJourneys(model, { ...baseOptions, maxJourneysPerPersona: 3 });
    expect(planned.map((p) => p.journey.name)).toEqual(['H1', 'E1', 'N1']);
  });

  it('orders journeys within a kind by priority', () => {
    const model: AppModel = {
      productSummary: '',
      personas: [persona()],
      journeys: [
        journey({ name: 'Low', priority: 'low' }),
        journey({ name: 'High', priority: 'high' }),
        journey({ name: 'Medium', priority: 'medium' }),
      ],
    };
    const planned = planJourneys(model, { ...baseOptions, maxJourneysPerPersona: 2 });
    expect(planned.map((p) => p.journey.name)).toEqual(['High', 'Medium']);
  });

  it('resolves relative start URLs against the base URL', () => {
    const model: AppModel = { productSummary: '', personas: [persona()], journeys: [journey({ startUrl: '/cart' })] };
    expect(planJourneys(model, baseOptions)[0].journey.startUrl).toBe('https://shop.example.com/cart');
  });

  it('keeps absolute same-origin start URLs', () => {
    const model: AppModel = {
      productSummary: '',
      personas: [persona()],
      journeys: [journey({ startUrl: 'https://shop.example.com/login?next=1' })],
    };
    expect(planJourneys(model, baseOptions)[0].journey.startUrl).toBe('https://shop.example.com/login?next=1');
  });

  it('falls back to the base URL for off-site or unparseable start URLs', () => {
    const model: AppModel = {
      productSummary: '',
      personas: [persona()],
      journeys: [
        journey({ name: 'Offsite', startUrl: 'https://evil.example.org/' }),
        journey({ name: 'Garbage', startUrl: 'http://[bad' }),
      ],
    };
    const planned = planJourneys(model, baseOptions);
    expect(planned.map((p) => p.journey.startUrl)).toEqual([
      'https://shop.example.com/',
      'https://shop.example.com/',
    ]);
  });

  it('returns nothing when the journey budget is zero', () => {
    const model: AppModel = { productSummary: '', personas: [persona()], journeys: [journey()] };
    expect(planJourneys(model, { ...baseOptions, maxJourneysPerPersona: 0 })).toEqual([]);
  });
});

describe('summarizePages', () => {
  it('strips screenshots and keeps a compact view of each page with locators', () => {
    const [summary] = summarizePages([page('https://shop.example.com/', 2)]);
    expect(summary).toEqual({
      url: 'https://shop.example.com/',
      title: 'Title of https://shop.example.com/',
      pageDescription: 'Description of https://shop.example.com/',
      elements: [
        `button "Button 0" → page.getByRole('button', { name: 'Button 0' })`,
        `button "Button 1" → page.getByRole('button', { name: 'Button 1' })`,
      ],
      forms: [],
      scenarios: ['[edge] Scenario A'],
    });
  });

  it('summarizes form flows with field labels, types and the submit control', () => {
    const p = page('https://shop.example.com/signup', 0);
    p.elementAnalysis.formFlows = [{
      name: 'Signup',
      fields: [
        { locator: "page.getByLabel('Email')", type: 'email', label: 'Email', sampleValue: 'a@example.com' },
        { locator: "page.getByLabel('Password')", type: 'password', label: 'Password', sampleValue: 'x' },
      ],
      submitLocator: "page.getByRole('button', { name: 'Create' })",
    }];
    expect(summarizePages([p])[0].forms).toEqual([
      "Signup: Email (email), Password (password) → page.getByRole('button', { name: 'Create' })",
    ]);
  });

  it('keeps forms and trims elements to stay within the per-page character budget', () => {
    const p = page('https://shop.example.com/', 200);
    p.elementAnalysis.formFlows = [{ name: 'Search', fields: [], submitLocator: 's' }];
    const [summary] = summarizePages([p], 1500);
    expect(summary.elements.join('\n').length).toBeLessThanOrEqual(1500);
    expect(summary.elements.length).toBeGreaterThan(0);
    expect(summary.forms).toHaveLength(1);
  });

  it('returns an empty list for no pages', () => {
    expect(summarizePages([])).toEqual([]);
  });
});

describe('selectRepresentativeScreenshots', () => {
  it('always includes the start page first, then the richest pages', () => {
    const pages = [page('/start', 1), page('/small', 2), page('/rich', 30), page('/medium', 10)];
    const shots = selectRepresentativeScreenshots(pages, 3);
    expect(shots.map((b) => b.toString())).toEqual(['/start', '/rich', '/medium']);
  });

  it('returns all screenshots when fewer pages than the limit', () => {
    expect(selectRepresentativeScreenshots([page('/only', 1)], 4)).toHaveLength(1);
  });

  it('returns nothing for no pages or a zero limit', () => {
    expect(selectRepresentativeScreenshots([], 4)).toEqual([]);
    expect(selectRepresentativeScreenshots([page('/a', 1)], 0)).toEqual([]);
  });
});

describe('buildJourneyObjective', () => {
  it('gives happy, edge and negative journeys distinct instructions', () => {
    const happy = buildJourneyObjective(persona(), journey({ kind: 'happy' }));
    const edge = buildJourneyObjective(persona(), journey({ kind: 'edge' }));
    const negative = buildJourneyObjective(persona(), journey({ kind: 'negative' }));
    expect(happy).toContain('Complete the journey successfully');
    expect(edge).toMatch(/valid but unusual/i);
    expect(edge).not.toMatch(/invalid/i);
    expect(negative).toMatch(/invalid input/i);
    expect(negative).toMatch(/do not correct it/i);
  });

  it('omits the planned-steps line when there are no steps', () => {
    expect(buildJourneyObjective(persona(), journey({ steps: [] }))).not.toContain('Planned steps');
  });

  it('describes the persona, the journey kind, and the expected outcome', () => {
    const objective = buildJourneyObjective(persona(), journey({ kind: 'negative', expectedOutcome: 'Card declined error' }));
    expect(objective).toContain('Shopper');
    expect(objective).toContain('Buy a product');
    expect(objective).toContain('negative');
    expect(objective).toContain('Card declined error');
  });
});

describe('flowFilePath', () => {
  const baseFlow: UserFlow = { name: 'Buy a product!', startUrl: '/', steps: [], endUrl: '/', success: true };

  it('nests persona flows under persona and kind', () => {
    const flow = { ...baseFlow, persona: persona(), journey: journey({ name: 'Checkout with Card', kind: 'edge' }) };
    expect(flowFilePath(flow)).toBe('flows/shopper/edge-checkout-with-card.spec.ts');
  });

  it('keeps legacy flows flat under flows/', () => {
    expect(flowFilePath(baseFlow)).toBe('flows/buy-a-product.spec.ts');
  });
});

describe('planJourneys persona resolution', () => {
  it('assigns a journey to one persona only, preferring an id match over a name match', () => {
    const model: AppModel = {
      productSummary: '',
      personas: [persona({ id: 'buyer', name: 'Shopper' }), persona({ id: 'shopper', name: 'Other' })],
      journeys: [journey({ personaId: 'shopper' })],
    };
    expect(planJourneys(model, baseOptions).map((p) => p.persona.id)).toEqual(['shopper']);
  });
});

describe('planJourneys URL filtering', () => {
  it('drops journeys whose start URL the crawl rules exclude', () => {
    const model: AppModel = {
      productSummary: '',
      personas: [persona()],
      journeys: [journey({ name: 'Logout', startUrl: '/logout' }), journey({ name: 'Cart', startUrl: '/cart' })],
    };
    const planned = planJourneys(model, { ...baseOptions, isAllowed: (url) => !url.includes('/logout') });
    expect(planned.map((p) => p.journey.name)).toEqual(['Cart']);
  });
});

describe('flowFilePath fallbacks', () => {
  const base: UserFlow = { name: 'Оплата', startUrl: '/', steps: [], endUrl: '/', success: true };

  it('uses a generic name when the journey name has no ASCII letters', () => {
    expect(flowFilePath({ ...base, persona: persona(), journey: journey({ name: 'Оплата' }) })).toBe('flows/shopper/happy-journey.spec.ts');
  });

  it('uses a generic name for legacy flows with no ASCII letters', () => {
    expect(flowFilePath(base)).toBe('flows/flow.spec.ts');
  });
});

describe('acceptVariants', () => {
  const happyFlow: UserFlow = {
    name: 'Shopper: Checkout', startUrl: 'https://shop.example.com/cart', endUrl: 'https://shop.example.com/done', success: true, steps: [],
    persona: persona(), journey: journey({ name: 'Checkout', startUrl: 'https://shop.example.com/cart' }),
  };
  const opts = { maxVariants: 2, kinds: ['happy', 'edge', 'negative'] as const, baseUrl: 'https://shop.example.com/', isAllowed: () => true };

  it('ties each variant to the source flow persona and journey', () => {
    const [v] = acceptVariants([journey({ name: 'Expired card', kind: 'negative', personaId: 'someone-else', change: 'use an expired card' })], happyFlow, { ...opts, kinds: [...opts.kinds] });
    expect(v.personaId).toBe('shopper');
    expect(v.derivedFrom).toBe('Checkout');
  });

  it('keeps only edge and negative variants of enabled kinds, up to the cap', () => {
    const variants = [
      journey({ name: 'Happy again', kind: 'happy', change: 'x' }),
      journey({ name: 'N1', kind: 'negative', objective: 'n1', change: 'x' }),
      journey({ name: 'E1', kind: 'edge', objective: 'e1', change: 'x' }),
      journey({ name: 'N2', kind: 'negative', objective: 'n2', change: 'x' }),
    ];
    expect(acceptVariants(variants, happyFlow, { ...opts, kinds: [...opts.kinds] }).map((v) => v.name)).toEqual(['N1', 'E1']);
    expect(acceptVariants(variants, happyFlow, { ...opts, kinds: ['edge'] }).map((v) => v.name)).toEqual(['E1']);
  });

  it('keeps a valid on-site start URL, including the site root, regardless of trailing slashes', () => {
    const variants = [journey({ name: 'Checkout', kind: 'negative', startUrl: '/checkout', objective: 'c', change: 'x' }), journey({ name: 'Root', kind: 'edge', startUrl: '/', objective: 'r', change: 'x' })];
    for (const baseUrl of ['https://shop.example.com/', 'https://shop.example.com']) {
      expect(acceptVariants(variants, happyFlow, { ...opts, baseUrl, maxVariants: 5, kinds: [...opts.kinds] }).map((v) => v.startUrl))
        .toEqual(['https://shop.example.com/checkout', 'https://shop.example.com/']);
    }
  });

  it('requires a variant to name the one thing it changes', () => {
    const accepted = acceptVariants([journey({ name: 'Vague', kind: 'negative' }), journey({ name: 'Clear', kind: 'negative', change: 'leave Email empty' })], happyFlow, { ...opts, kinds: [...opts.kinds] });
    expect(accepted.map((v) => v.name)).toEqual(['Clear']);
  });

  it('drops variants that repeat an existing journey by name or objective', () => {
    const existing = [journey({ name: 'Bad card', objective: 'Pay with an expired card' })];
    const accepted = acceptVariants([
      journey({ name: 'bad card!', kind: 'negative', change: 'x' }),
      journey({ name: 'Other', kind: 'negative', objective: 'Pay with an expired card.', change: 'x' }),
      journey({ name: 'New', kind: 'negative', objective: 'Leave the card number empty', change: 'x' }),
    ], happyFlow, { ...opts, kinds: [...opts.kinds], existing });
    expect(accepted.map((v) => v.name)).toEqual(['New']);
  });

  it('defaults the start URL to the source flow start and drops off-site or excluded ones', () => {
    const variants = [
      journey({ name: 'Relative', kind: 'negative', startUrl: '', objective: 'r', change: 'x' }),
      journey({ name: 'Offsite', kind: 'negative', startUrl: 'https://evil.example/', objective: 'o', change: 'x' }),
      journey({ name: 'Excluded', kind: 'edge', startUrl: '/admin', objective: 'e', change: 'x' }),
    ];
    const accepted = acceptVariants(variants, happyFlow, { ...opts, maxVariants: 5, kinds: [...opts.kinds], isAllowed: (u) => !u.includes('/admin') });
    expect(accepted.map((v) => [v.name, v.startUrl])).toEqual([
      ['Relative', 'https://shop.example.com/cart'],
      ['Offsite', 'https://shop.example.com/cart'],
    ]);
  });

  it('returns nothing for a zero cap or a flow without a journey', () => {
    expect(acceptVariants([journey({ kind: 'negative', change: 'x' })], happyFlow, { ...opts, maxVariants: 0, kinds: [...opts.kinds] })).toEqual([]);
    expect(acceptVariants([journey({ kind: 'negative', change: 'x' })], { ...happyFlow, journey: undefined }, { ...opts, kinds: [...opts.kinds] })).toEqual([]);
  });
});
