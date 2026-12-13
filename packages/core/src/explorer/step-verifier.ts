import { z } from 'zod';
import type { ModelClient } from '../ai/model-client.js';
import type { StepVerdict } from '../ai/provider.js';
import { completeJson } from '../ai/structured.js';
import type { RetryOptions } from '../ai/structured.js';
import { buildStepVerificationPrompt } from '../ai/prompts/step-verification.js';
import type { CaptureResult } from '../browser/page-capture.js';
import { summarizeChange } from './observation.js';

export interface VerifyInput {
  expectation: string;
  before: CaptureResult;
  after: CaptureResult;
}

export interface StepVerifier {
  verify(input: VerifyInput): Promise<StepVerdict>;
}

export const StepVerdictSchema = z.object({
  met: z.preprocess((v) => (typeof v === 'string' ? /^(yes|true|met)$/i.test(v.trim()) : v), z.boolean()),
  // Values of 2 or more are percentages ("85"); slightly-over-1 values are clamped probabilities.
  confidence: z.coerce.number().transform((n) => Math.min(1, Math.max(0, n >= 2 ? n / 100 : n))),
  reason: z.string().default(''),
  exactTextMatches: z.boolean().optional(),
  observedText: z.string().optional(),
});

/** Quoted fragments in a claim, e.g. 'Shows "Invalid email"' → ["Invalid email"]. */
function quotedText(claim: string): string[] {
  return [...claim.matchAll(/["“']([^"”']{2,})["”']/g)].map((m) => m[1]);
}

/** Vision check that sees only the claim and the before/after state, never the explorer's reasoning. */
export class VisionStepVerifier implements StepVerifier {
  constructor(private client: ModelClient, private retry: RetryOptions = {}) {}

  async verify({ expectation, before, after }: VerifyInput): Promise<StepVerdict> {
    const verdict = await completeJson(this.client, {
      prompt: buildStepVerificationPrompt(expectation, summarizeChange(before, after), after.ariaSnapshot, after.url),
      images: [before.screenshot, after.screenshot],
      maxTokens: 512,
      schema: StepVerdictSchema,
      label: 'step verification',
      temperature: 0,
    }, this.retry);
    // Exact wording is checkable without a model; trust the page over the model's reading of it.
    const quotes = quotedText(expectation);
    if (quotes.length === 0) return verdict;
    const page = after.ariaSnapshot.toLowerCase();
    return { ...verdict, exactTextMatches: quotes.every((q) => page.includes(q.toLowerCase())) };
  }
}
