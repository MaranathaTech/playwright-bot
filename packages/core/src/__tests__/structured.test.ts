import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { completeJson, completeCode, extractJson, extractCode } from '../ai/structured.js';
import type { CompletionRequest, ModelClient } from '../ai/model-client.js';

/** Scripted client: each call returns the next response, or throws it if it's an Error. */
class ScriptedClient implements ModelClient {
  requests: CompletionRequest[] = [];
  constructor(private responses: (string | Error)[]) {}
  async completeText(req: CompletionRequest): Promise<string> {
    this.requests.push(req);
    const next = this.responses.shift();
    if (next === undefined) throw new Error('script exhausted');
    if (next instanceof Error) throw next;
    return next;
  }
}

const Schema = z.object({ answer: z.number() });
const noDelay = { delay: async () => {} };

describe('extractJson', () => {
  it('extracts a fenced json block', () => {
    expect(extractJson('Here:\n```json\n{"a":1}\n```\nthanks')).toBe('{"a":1}');
  });

  it('extracts a raw object surrounded by prose', () => {
    expect(extractJson('Sure! {"a":{"b":2}} hope that helps')).toBe('{"a":{"b":2}}');
  });

  it('keeps valid JSON whole even when a string value contains a code fence', () => {
    const raw = JSON.stringify({ suggestion: "use:\n```ts\nexpect(x).toBe(1)\n```" });
    expect(extractJson(raw)).toBe(raw);
  });

  it('returns the text unchanged when there is no JSON', () => {
    expect(extractJson('no json here')).toBe('no json here');
  });
});

describe('extractCode', () => {
  it('extracts a fenced typescript block', () => {
    expect(extractCode("```typescript\nconst a = 1;\n```")).toBe('const a = 1;');
  });

  it('extracts a fenced ts block', () => {
    expect(extractCode("text\n```ts\ntest('x', () => {});\n```")).toBe("test('x', () => {});");
  });

  it('returns trimmed text when there is no fence', () => {
    expect(extractCode('  const a = 1;\n')).toBe('const a = 1;');
  });
});

describe('completeJson', () => {
  it('parses and validates a valid response on the first attempt', async () => {
    const client = new ScriptedClient(['{"answer": 42}']);
    await expect(completeJson(client, { prompt: 'q', maxTokens: 10, schema: Schema }, noDelay)).resolves.toEqual({ answer: 42 });
    expect(client.requests).toHaveLength(1);
    expect(client.requests[0].json).toBe(true);
  });

  it('passes images and token limit through to the client', async () => {
    const client = new ScriptedClient(['{"answer": 1}']);
    const img = Buffer.from('png');
    await completeJson(client, { prompt: 'q', images: [img], maxTokens: 77, schema: Schema }, noDelay);
    expect(client.requests[0].images).toEqual([img]);
    expect(client.requests[0].maxTokens).toBe(77);
  });

  it('re-prompts with the validation error when the response does not match the schema', async () => {
    const client = new ScriptedClient(['{"answer": "forty-two"}', '{"answer": 42}']);
    await expect(completeJson(client, { prompt: 'original', maxTokens: 10, schema: Schema }, noDelay)).resolves.toEqual({ answer: 42 });
    expect(client.requests[1].prompt).toContain('original');
    expect(client.requests[1].prompt).toContain('answer');
    expect(client.requests[1].prompt).toMatch(/invalid/i);
  });

  it('re-prompts when the response is not JSON at all', async () => {
    const client = new ScriptedClient(['I cannot do that', '{"answer": 3}']);
    await expect(completeJson(client, { prompt: 'p', maxTokens: 10, schema: Schema }, noDelay)).resolves.toEqual({ answer: 3 });
    expect(client.requests[1].prompt).toMatch(/invalid/i);
  });

  it('retries transport errors with backoff and the unchanged prompt', async () => {
    const delays: number[] = [];
    const client = new ScriptedClient([new Error('ECONNRESET'), '{"answer": 5}']);
    const result = await completeJson(client, { prompt: 'p', maxTokens: 10, schema: Schema }, {
      delay: async (ms) => { delays.push(ms); },
    });
    expect(result).toEqual({ answer: 5 });
    expect(delays).toEqual([1000]);
    expect(client.requests[1].prompt).toBe('p');
  });

  it('does not back off on validation re-prompts, and backs off progressively on transport errors', async () => {
    const delays: number[] = [];
    const delay = async (ms: number) => { delays.push(ms); };
    await completeJson(new ScriptedClient(['bad', '{"answer": 1}']), { prompt: 'p', maxTokens: 10, schema: Schema }, { delay });
    expect(delays).toEqual([]);
    await completeJson(new ScriptedClient([new Error('a'), new Error('b'), '{"answer": 1}']), { prompt: 'p', maxTokens: 10, schema: Schema }, { delay });
    expect(delays).toEqual([1000, 2000]);
  });

  it('does not stack earlier validation errors into later re-prompts', async () => {
    const client = new ScriptedClient(['first bad', '{"answer": "x"}', '{"answer": 1}']);
    await completeJson(client, { prompt: 'p', maxTokens: 10, schema: Schema }, noDelay);
    expect(client.requests[2].prompt.match(/previous response was invalid/g)).toHaveLength(1);
  });

  it('keeps the last validation reason when the final attempt fails in transport', async () => {
    const client = new ScriptedClient(['{"answer": "x"}', new Error('ECONNRESET'), new Error('ECONNRESET')]);
    const err = await completeJson(client, { prompt: 'p', maxTokens: 10, schema: Schema }, noDelay).then(() => null, (e: Error) => e);
    expect(err?.message).toContain('ECONNRESET');
    expect(err?.message).toMatch(/answer/);
  });

  it('gives up after maxAttempts and reports what was attempted', async () => {
    const client = new ScriptedClient(['bad', 'bad', 'bad', '{"answer": 1}']);
    await expect(completeJson(client, { prompt: 'p', maxTokens: 10, schema: Schema, label: 'app model' }, noDelay))
      .rejects.toThrow(/app model.*3 attempts/);
    expect(client.requests).toHaveLength(3);
  });

  it('honors a custom maxAttempts', async () => {
    const client = new ScriptedClient([new Error('down'), '{"answer": 1}']);
    await expect(completeJson(client, { prompt: 'p', maxTokens: 10, schema: Schema }, { ...noDelay, maxAttempts: 1 }))
      .rejects.toThrow(/down/);
  });
});

describe('completeCode', () => {
  it('extracts code from the response without requesting JSON mode', async () => {
    const client = new ScriptedClient(["```ts\ntest('a', async () => {});\n```"]);
    await expect(completeCode(client, { prompt: 'p', maxTokens: 10 }, noDelay)).resolves.toBe("test('a', async () => {});");
    expect(client.requests[0].json).toBeFalsy();
  });

  it('gives up after maxAttempts', async () => {
    const client = new ScriptedClient([new Error('503'), new Error('503'), 'const x = 1;']);
    await expect(completeCode(client, { prompt: 'p', maxTokens: 10 }, { ...noDelay, maxAttempts: 2 })).rejects.toThrow('503');
    expect(client.requests).toHaveLength(2);
  });

  it('retries transport errors', async () => {
    const client = new ScriptedClient([new Error('503'), 'const x = 1;']);
    await expect(completeCode(client, { prompt: 'p', maxTokens: 10 }, noDelay)).resolves.toBe('const x = 1;');
  });
});
