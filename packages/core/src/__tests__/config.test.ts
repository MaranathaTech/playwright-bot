import { describe, it, expect } from 'vitest';
import { defineConfig, defaultConfig } from '../config.js';

describe('defineConfig', () => {
  it('should return defaults when called with empty object', () => {
    const config = defineConfig({});
    expect(config.ai.provider).toBe('anthropic');
    expect(config.explore.depth).toBe(1);
    expect(config.explore.maxPages).toBe(20);
    expect(config.browser.headed).toBe(false);
    expect(config.output.dir).toBe('./tests/generated');
  });

  it('should override top-level properties', () => {
    const config = defineConfig({ baseUrl: 'https://test.com' });
    expect(config.baseUrl).toBe('https://test.com');
  });

  it('should deep-merge ai settings', () => {
    const config = defineConfig({
      ai: { provider: 'openai', model: 'gpt-4o' },
    });
    expect(config.ai.provider).toBe('openai');
    expect(config.ai.model).toBe('gpt-4o');
  });

  it('should deep-merge explore settings', () => {
    const config = defineConfig({
      explore: { depth: 2, maxPages: 50 },
    });
    expect(config.explore.depth).toBe(2);
    expect(config.explore.maxPages).toBe(50);
    expect(config.explore.strategy).toBe('bfs'); // default preserved
  });

  it('should deep-merge browser settings', () => {
    const config = defineConfig({
      browser: { headed: true },
    });
    expect(config.browser.headed).toBe(true);
    expect(config.browser.viewportWidth).toBe(1280); // default preserved
  });

  it('should deep-merge output settings', () => {
    const config = defineConfig({
      output: { dir: './custom-dir' },
    });
    expect(config.output.dir).toBe('./custom-dir');
    expect(config.output.saveReport).toBe(true); // default preserved
  });
});

describe('defaultConfig', () => {
  it('should have sane defaults', () => {
    expect(defaultConfig.ai.provider).toBe('anthropic');
    expect(defaultConfig.explore.depth).toBe(1);
    expect(defaultConfig.explore.maxPages).toBe(20);
    expect(defaultConfig.explore.maxStepsPerFlow).toBe(10);
    expect(defaultConfig.explore.strategy).toBe('bfs');
    expect(defaultConfig.browser.headed).toBe(false);
    expect(defaultConfig.browser.viewportWidth).toBe(1280);
    expect(defaultConfig.browser.viewportHeight).toBe(720);
    expect(defaultConfig.browser.timeout).toBe(30_000);
    expect(defaultConfig.output.dir).toBe('./tests/generated');
    expect(defaultConfig.output.saveReport).toBe(true);
  });
});

describe('persona settings', () => {
  it('enables persona-driven exploration by default with a bounded budget', () => {
    const { personas } = defineConfig({}).explore;
    expect(personas.enabled).toBe(true);
    expect(personas.maxPersonas).toBe(3);
    expect(personas.maxJourneysPerPersona).toBe(4);
    expect(personas.kinds).toEqual(['happy', 'edge', 'negative']);
    expect(personas.maxScreenshots).toBe(4);
  });

  it('deep-merges a partial personas block, preserving other defaults', () => {
    const config = defineConfig({ explore: { personas: { maxPersonas: 1 } } });
    expect(config.explore.personas.maxPersonas).toBe(1);
    expect(config.explore.personas.enabled).toBe(true);
    expect(config.explore.personas.maxJourneysPerPersona).toBe(4);
    expect(config.explore.maxPages).toBe(20);
  });

  it('replaces the kinds list rather than merging it', () => {
    const config = defineConfig({ explore: { personas: { kinds: ['negative'] } } });
    expect(config.explore.personas.kinds).toEqual(['negative']);
  });
});

describe('jury settings', () => {
  it('enables the four-expert jury by default with one revision round', () => {
    const { jury } = defineConfig({});
    expect(jury.enabled).toBe(true);
    expect(jury.judges).toEqual(['qa-lead', 'ux', 'accessibility', 'security']);
    expect(jury.minScore).toBe(7);
    expect(jury.vetoOnCritical).toBe(true);
    expect(jury.maxRevisions).toBe(1);
    expect(jury.reviewAppModel).toBe(true);
    expect(jury.reviewTests).toBe(true);
  });

  it('has no separate judge model by default', () => {
    expect(defineConfig({}).jury.ai).toBeUndefined();
  });

  it('deep-merges partial jury settings', () => {
    const { jury } = defineConfig({ jury: { minScore: 8, judges: ['security'] } });
    expect(jury.minScore).toBe(8);
    expect(jury.judges).toEqual(['security']);
    expect(jury.enabled).toBe(true);
  });
});

describe('verification settings', () => {
  it('verifies journey outcomes by default but not every step', () => {
    const { verification } = defineConfig({}).explore;
    expect(verification).toEqual({ enabled: true, steps: false, minConfidence: 0.6 });
  });

  it('deep-merges partial verification settings', () => {
    const { verification, personas } = defineConfig({ explore: { verification: { steps: true } } }).explore;
    expect(verification.steps).toBe(true);
    expect(verification.enabled).toBe(true);
    expect(personas.maxVariantsPerJourney).toBe(1);
  });
});

describe('execution settings', () => {
  it('is off by default because it executes the generated tests against the target site', () => {
    expect(defineConfig({}).execution).toEqual({ enabled: false, maxRepairs: 2, timeoutMs: 300_000, workers: 1 });
  });

  it('deep-merges partial execution settings', () => {
    expect(defineConfig({ execution: { enabled: true } }).execution).toMatchObject({ enabled: true, maxRepairs: 2 });
  });
});
