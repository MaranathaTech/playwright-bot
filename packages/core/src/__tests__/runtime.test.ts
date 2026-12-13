import { describe, it, expect } from 'vitest';
import { createRuntime } from '../runtime.js';
import { defineConfig } from '../config.js';
import type { ModelClient, ModelClientConfig } from '../ai/model-client.js';

const fakeClient = (label: string): ModelClient & { label: string } => ({ label, completeText: async () => '' });

describe('createRuntime', () => {
  it('creates one model client and shares it across provider, author and jury', async () => {
    const created: ModelClientConfig[] = [];
    const runtime = await createRuntime(defineConfig({}), {
      createClient: async (cfg) => { created.push(cfg); return fakeClient('main'); },
    });
    expect(created).toHaveLength(1);
    expect(runtime.provider).toBeDefined();
    expect(runtime.author).toBeDefined();
    expect(runtime.panel).toBeDefined();
  });

  it('builds no panel when the jury is disabled', async () => {
    const runtime = await createRuntime(defineConfig({ jury: { enabled: false } }), { createClient: async () => fakeClient('main') });
    expect(runtime.panel).toBeUndefined();
  });

  it('builds no panel when neither the app model nor tests are reviewed', async () => {
    const runtime = await createRuntime(defineConfig({ jury: { reviewAppModel: false, reviewTests: false } }), { createClient: async () => fakeClient('main') });
    expect(runtime.panel).toBeUndefined();
  });

  it('gives the jury its own client when jury.ai overrides the model', async () => {
    const created: ModelClientConfig[] = [];
    await createRuntime(defineConfig({ ai: { provider: 'anthropic', model: 'gen-model' }, jury: { ai: { provider: 'openai', model: 'judge-model' } } }), {
      createClient: async (cfg) => { created.push(cfg); return fakeClient(cfg.model ?? ''); },
    });
    expect(created.map((c) => [c.provider, c.model])).toEqual([['anthropic', 'gen-model'], ['openai', 'judge-model']]);
  });

  it('builds a step verifier unless verification is disabled', async () => {
    const make = { createClient: async () => fakeClient('main') };
    expect((await createRuntime(defineConfig({}), make)).verifier).toBeDefined();
    expect((await createRuntime(defineConfig({ explore: { verification: { enabled: false } } }), make)).verifier).toBeUndefined();
  });

  it('gives the verifier its own client when verification.ai overrides the model', async () => {
    const created: ModelClientConfig[] = [];
    await createRuntime(defineConfig({ jury: { enabled: false }, explore: { verification: { ai: { model: 'checker' } } } }), {
      createClient: async (cfg) => { created.push(cfg); return fakeClient(cfg.model ?? ''); },
    });
    expect(created.map((c) => c.model)).toEqual([undefined, 'checker']);
  });

  it('builds a spec runner only when execution is enabled', async () => {
    const make = { createClient: async () => fakeClient('main') };
    expect((await createRuntime(defineConfig({}), make)).runner).toBeUndefined();
    expect((await createRuntime(defineConfig({ execution: { enabled: true } }), make)).runner).toBeDefined();
  });

  it('passes jury policy and revision settings from config to the panel', async () => {
    const runtime = await createRuntime(defineConfig({ jury: { minScore: 8, maxRevisions: 2, reviewAppModel: false } }), { createClient: async () => fakeClient('main') });
    expect(runtime.panel?.options).toMatchObject({ minScore: 8, maxRevisions: 2, reviewAppModel: false, reviewTests: true });
  });
});
