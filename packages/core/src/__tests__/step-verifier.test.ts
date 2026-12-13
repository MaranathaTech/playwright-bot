import { describe, it, expect } from 'vitest';
import { VisionStepVerifier, StepVerdictSchema } from '../explorer/step-verifier.js';
import type { CompletionRequest, ModelClient } from '../ai/model-client.js';
import type { CaptureResult } from '../browser/page-capture.js';

class ScriptedClient implements ModelClient {
  requests: CompletionRequest[] = [];
  constructor(private reply: string) {}
  async completeText(req: CompletionRequest): Promise<string> {
    this.requests.push(req);
    return this.reply;
  }
}

const capture = (url: string, aria: string, shot: string): CaptureResult => ({
  url, ariaSnapshot: aria, screenshot: Buffer.from(shot), title: 't', links: [],
});
const before = capture('https://x.test/s', '- textbox "Email"', 'before-png');
const after = capture('https://x.test/s', '- textbox "Email"\n- status: Invalid email', 'after-png');

describe('StepVerdictSchema', () => {
  it('clamps confidence into 0-1 and reads percentages', () => {
    expect(StepVerdictSchema.parse({ met: true, confidence: 1.4, reason: 'r' }).confidence).toBe(1);
    expect(StepVerdictSchema.parse({ met: true, confidence: 85, reason: 'r' }).confidence).toBe(0.85);
    expect(StepVerdictSchema.parse({ met: false, confidence: -1, reason: 'r' }).confidence).toBe(0);
  });

  it('accepts "yes"/"no" strings for met', () => {
    expect(StepVerdictSchema.parse({ met: 'yes', confidence: 0.5, reason: 'r' }).met).toBe(true);
    expect(StepVerdictSchema.parse({ met: 'No', confidence: 0.5, reason: 'r' }).met).toBe(false);
  });

  it('rejects a verdict without met', () => {
    expect(() => StepVerdictSchema.parse({ confidence: 0.5, reason: 'r' })).toThrow();
  });
});

describe('VisionStepVerifier', () => {
  it('judges the expectation against before/after screenshots and the observed change, deterministically', async () => {
    const client = new ScriptedClient(JSON.stringify({ met: true, confidence: 0.9, reason: 'status shows Invalid email' }));
    const verdict = await new VisionStepVerifier(client, { delay: async () => {} }).verify({ expectation: 'An invalid email error appears', before, after });

    expect(verdict).toEqual({ met: true, confidence: 0.9, reason: 'status shows Invalid email' });
    const [req] = client.requests;
    expect(req.images?.map((b) => b.toString())).toEqual(['before-png', 'after-png']);
    expect(req.prompt).toContain('An invalid email error appears');
    expect(req.prompt).toContain('status: Invalid email');
    expect(req.temperature).toBe(0);
  });

  it('judges intent separately from exact wording', async () => {
    const client = new ScriptedClient(JSON.stringify({ met: true, confidence: 0.9, reason: 'error shown', exactTextMatches: false, observedText: 'Please enter a valid email' }));
    const verdict = await new VisionStepVerifier(client, { delay: async () => {} }).verify({ expectation: 'An error is shown', before, after });
    expect(client.requests[0].prompt).toMatch(/intent/i);
    expect(verdict.observedText).toBe('Please enter a valid email');
  });

  it('checks quoted text in the claim against the page itself, overriding the model', async () => {
    const client = new ScriptedClient(JSON.stringify({ met: true, confidence: 0.9, reason: 'ok', exactTextMatches: true }));
    const verifier = new VisionStepVerifier(client, { delay: async () => {} });
    expect((await verifier.verify({ expectation: 'Shows "Invalid email"', before, after })).exactTextMatches).toBe(true);
    expect((await verifier.verify({ expectation: 'Shows "Email is required"', before, after })).exactTextMatches).toBe(false);
  });

  it('is told to be skeptical and not to give the benefit of the doubt', async () => {
    const client = new ScriptedClient(JSON.stringify({ met: false, confidence: 0.7, reason: 'nothing changed' }));
    await new VisionStepVerifier(client, { delay: async () => {} }).verify({ expectation: 'x', before, after });
    expect(client.requests[0].prompt).toMatch(/only if you can see clear evidence/i);
  });
});
