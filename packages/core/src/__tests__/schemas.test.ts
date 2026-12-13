import { describe, it, expect } from 'vitest';
import {
  ActionDecisionSchema,
  AppModelSchema,
  PageElementAnalysisSchema,
  PersonaSchema,
  JourneySchema,
} from '../ai/provider.js';
import { slugify } from '../util/text.js';

const baseJourney = {
  name: 'Checkout', personaId: 'shopper', kind: 'happy', priority: 'high',
  startUrl: '/', objective: 'Buy', steps: [], expectedOutcome: 'Done',
};

describe('slugify', () => {
  it('lowercases and hyphenates', () => {
    expect(slugify('First_Time Visitor!')).toBe('first-time-visitor');
  });

  it('returns an empty string for text with no ASCII letters or digits', () => {
    expect(slugify('Оплата')).toBe('');
  });
});

describe('PersonaSchema', () => {
  const base = { name: 'Power User', description: 'd', goals: ['g'], accessLevel: 'anonymous' };

  it('normalizes non-slug ids instead of rejecting them', () => {
    expect(PersonaSchema.parse({ ...base, id: 'First_Time Visitor' }).id).toBe('first-time-visitor');
  });

  it('derives the id from the name when the id is missing or unusable', () => {
    expect(PersonaSchema.parse(base).id).toBe('power-user');
    expect(PersonaSchema.parse({ ...base, id: '!!!' }).id).toBe('power-user');
  });

  it('falls back to a generic id when neither id nor name yields a slug', () => {
    expect(PersonaSchema.parse({ ...base, id: '', name: 'Покупатель' }).id).toBe('persona');
  });

  it('maps access-level synonyms and casing', () => {
    expect(PersonaSchema.parse({ ...base, accessLevel: 'Authenticated' }).accessLevel).toBe('authenticated');
    expect(PersonaSchema.parse({ ...base, accessLevel: 'guest' }).accessLevel).toBe('anonymous');
    expect(PersonaSchema.parse({ ...base, accessLevel: 'Administrator' }).accessLevel).toBe('admin');
    expect(PersonaSchema.parse({ ...base, accessLevel: 'logged-in' }).accessLevel).toBe('authenticated');
  });

  it('treats an unknown access level as authenticated (conservative: skipped without auth)', () => {
    expect(PersonaSchema.parse({ ...base, accessLevel: 'wizard' }).accessLevel).toBe('authenticated');
  });

  it('defaults missing goals to an empty list', () => {
    const { goals: _goals, ...noGoals } = base;
    expect(PersonaSchema.parse(noGoals).goals).toEqual([]);
  });
});

describe('JourneySchema', () => {
  it.each([
    ['Happy Path', 'happy'], ['happy-path', 'happy'], ['positive', 'happy'],
    ['Edge Case', 'edge'], ['edge-case', 'edge'], ['boundary', 'edge'],
    ['negative case', 'negative'], ['error', 'negative'], ['invalid', 'negative'],
  ])('maps kind %s to %s', (input, expected) => {
    expect(JourneySchema.parse({ ...baseJourney, kind: input }).kind).toBe(expected);
  });

  it.each([['Critical', 'high'], ['P1', 'high'], ['normal', 'medium'], ['LOW', 'low'], ['whenever', 'medium']])(
    'maps priority %s to %s', (input, expected) => {
      expect(JourneySchema.parse({ ...baseJourney, priority: input }).priority).toBe(expected);
    },
  );

  it('defaults an unknown kind to happy', () => {
    expect(JourneySchema.parse({ ...baseJourney, kind: 'exploratory' }).kind).toBe('happy');
  });

  it('defaults missing steps to an empty list', () => {
    const { steps: _steps, ...noSteps } = baseJourney;
    expect(JourneySchema.parse(noSteps).steps).toEqual([]);
  });
});

describe('AppModelSchema', () => {
  it('still requires at least one persona', () => {
    expect(() => AppModelSchema.parse({ productSummary: 'x', personas: [], journeys: [] })).toThrow();
  });

  it('ignores extra fields the model adds', () => {
    const parsed = AppModelSchema.parse({
      productSummary: 'x',
      confidence: 0.9,
      personas: [{ id: 'a', name: 'A', description: '', goals: [], accessLevel: 'anonymous', age: 30 }],
      journeys: [],
    });
    expect(parsed.personas[0]).not.toHaveProperty('age');
  });
});

describe('PageElementAnalysisSchema', () => {
  it('tolerates unknown element types, locator strategies and missing lists', () => {
    const parsed = PageElementAnalysisSchema.parse({
      pageDescription: 'p',
      elements: [{ type: 'slider', label: 'Volume', locator: "page.getByRole('slider')", locatorStrategy: 'role', description: '' }],
    });
    expect(parsed.elements[0].type).toBe('other');
    expect(parsed.elements[0].locatorStrategy).toBe('locator');
    expect(parsed.testScenarios).toEqual([]);
    expect(parsed.formFlows).toEqual([]);
  });
});

describe('ActionDecisionSchema', () => {
  const base = { reasoning: 'r', expectation: 'e', flowComplete: false };

  it.each([['type', 'fill'], ['input', 'fill'], ['check', 'click'], ['tap', 'click'], ['goto', 'navigate'], ['finish', 'done'], ['CLICK', 'click']])(
    'maps action %s to %s', (input, expected) => {
      const selector = expected === 'done' ? undefined : "page.getByRole('button')";
      expect(ActionDecisionSchema.parse({ ...base, action: input, selector, value: '/x' }).action).toBe(expected);
    },
  );

  it('requires a selector for element actions', () => {
    expect(() => ActionDecisionSchema.parse({ ...base, action: 'click' })).toThrow(/selector/);
  });

  it('does not require a selector for done or navigate', () => {
    expect(() => ActionDecisionSchema.parse({ ...base, action: 'done' })).not.toThrow();
    expect(() => ActionDecisionSchema.parse({ ...base, action: 'navigate', value: '/home' })).not.toThrow();
  });

  it('requires a target for navigate', () => {
    expect(() => ActionDecisionSchema.parse({ ...base, action: 'navigate' })).toThrow(/navigate/);
  });
});

describe('ActionDecisionSchema outcome', () => {
  const base = { action: 'done', reasoning: 'r', expectation: '', flowComplete: true };

  it('defaults outcome to in_progress and evidence to empty', () => {
    const parsed = ActionDecisionSchema.parse(base);
    expect(parsed.outcome).toBe('in_progress');
    expect(parsed.observedEvidence).toBe('');
  });

  it('rejects an unrecognized outcome so the model is re-prompted instead of recording a false failure', () => {
    expect(() => ActionDecisionSchema.parse({ ...base, outcome: 'finished nicely' })).toThrow();
  });

  it.each([['achieved', 'achieved'], ['Rejected As Expected', 'rejected_as_expected'], ['rejected', 'rejected_as_expected'], ['success', 'achieved'], ['blocked', 'blocked'], ['unexpected', 'unexpected']])(
    'maps outcome %s to %s', (input, expected) => {
      expect(ActionDecisionSchema.parse({ ...base, outcome: input }).outcome).toBe(expected);
    },
  );
});
