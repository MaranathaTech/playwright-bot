import { describe, it, expect } from 'vitest';
import { buildCliConfig } from '../cli-config.js';

describe('buildCliConfig', () => {
  it('uses the URL argument as the base URL', () => {
    expect(buildCliConfig('https://app.test', {}, undefined).baseUrl).toBe('https://app.test');
  });

  it('keeps config-file values when the matching flag was not passed', () => {
    const config = buildCliConfig('https://app.test', {}, {
      ai: { provider: 'openai', model: 'gpt-4o' },
      explore: { depth: 2, maxPages: 50 },
      browser: { headed: true },
      output: { dir: './e2e/generated' },
      execution: { enabled: true, maxRepairs: 3 },
    });
    expect(config.ai).toMatchObject({ provider: 'openai', model: 'gpt-4o' });
    expect(config.explore).toMatchObject({ depth: 2, maxPages: 50 });
    expect(config.browser.headed).toBe(true);
    expect(config.output.dir).toBe('./e2e/generated');
    expect(config.execution).toMatchObject({ enabled: true, maxRepairs: 3 });
  });

  it('lets explicit flags override the config file', () => {
    const config = buildCliConfig('https://app.test', {
      provider: 'ollama', model: 'llava', depth: '1', maxPages: '5', headed: false, output: './out', include: '/a, /b', exclude: '/admin',
    }, { ai: { provider: 'openai' }, explore: { depth: 2, maxPages: 50 }, browser: { headed: true }, output: { dir: './e2e' } });
    expect(config.ai).toMatchObject({ provider: 'ollama', model: 'llava' });
    expect(config.explore).toMatchObject({ depth: 1, maxPages: 5, include: ['/a', '/b'], exclude: ['/admin'] });
    expect(config.browser.headed).toBe(false);
    expect(config.output.dir).toBe('./out');
  });

  it('turns on test execution with --run-tests, keeping other execution settings', () => {
    const config = buildCliConfig('https://app.test', { runTests: true }, { execution: { maxRepairs: 4 } });
    expect(config.execution).toMatchObject({ enabled: true, maxRepairs: 4 });
  });

  it('leaves execution off without --run-tests or config', () => {
    expect(buildCliConfig('https://app.test', {}, undefined).execution.enabled).toBe(false);
  });

  it('applies --auth-state over the config file storage state', () => {
    expect(buildCliConfig('https://app.test', { authState: './a.json' }, { auth: { storageState: './b.json' } }).auth?.storageState).toBe('./a.json');
    expect(buildCliConfig('https://app.test', {}, { auth: { storageState: './b.json' } }).auth?.storageState).toBe('./b.json');
  });

  it('can pin explore settings for single-page commands', () => {
    expect(buildCliConfig('https://app.test', { maxPages: '20' }, undefined, { explore: { maxPages: 1 } }).explore.maxPages).toBe(1);
  });

  it('rejects non-numeric depth or page counts', () => {
    expect(() => buildCliConfig('https://app.test', { depth: 'deep' }, undefined)).toThrow(/depth/);
    expect(() => buildCliConfig('https://app.test', { maxPages: 'lots' }, undefined)).toThrow(/max-pages/);
  });
});
