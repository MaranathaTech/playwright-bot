import type { ModelClient } from '../ai/model-client.js';
import type { PageAnalysis, UserFlow } from '../ai/provider.js';
import { z } from 'zod';
import { completeCode, completeJson, extractCode } from '../ai/structured.js';
import { lenientEnum } from '../ai/provider.js';
import type { RetryOptions } from '../ai/structured.js';
import { buildTestGenerationPrompt } from '../ai/prompts/test-generation.js';
import { buildTestRepairPrompt } from '../ai/prompts/test-repair.js';
import type { Verdict } from '../judge/jury.js';
import { buildTestRevisionPrompt } from '../judge/prompts.js';
import { ensurePlaywrightImport } from './playwright-code.js';

const MAX_TOKENS = 8192;

const RepairSchema = z.object({
  diagnosis: lenientEnum(['test_wrong', 'app_wrong', 'flaky', 'env'], {
    test: 'test_wrong', 'test-bug': 'test_wrong', 'wrong-test': 'test_wrong',
    app: 'app_wrong', 'app-bug': 'app_wrong', defect: 'app_wrong', regression: 'app_wrong',
    flake: 'flaky', timing: 'flaky', environment: 'env', infra: 'env', infrastructure: 'env',
  }),
  evidence: z.string().default(''),
  code: z.string().default(''),
});

export type RepairDiagnosis = 'test_wrong' | 'app_wrong' | 'flaky' | 'env';

export interface RepairResult {
  diagnosis: RepairDiagnosis;
  evidence: string;
  code: string;
}

export interface RepairExtras {
  /** Accessibility snapshot of the page when the test failed */
  failurePage?: string;
  /** Screenshot of the page when the test failed */
  screenshot?: Buffer;
  /** Error from the previous repair round, so the model doesn't oscillate between fixes */
  previousError?: string;
}

/** The single place generated test code is written or rewritten by the model. */
export class TestAuthor {
  constructor(private client: ModelClient, private retry: RetryOptions = {}) {}

  async generate(source: PageAnalysis | UserFlow): Promise<string> {
    return this.write(buildTestGenerationPrompt(source));
  }

  async revise(code: string, verdict: Verdict, context: string): Promise<string> {
    return this.write(buildTestRevisionPrompt(code, verdict, context));
  }

  async repair(code: string, error: string, context: string, extra: RepairExtras = {}): Promise<RepairResult> {
    const result = await completeJson(this.client, {
      prompt: buildTestRepairPrompt({ code, error, context, failurePage: extra.failurePage, previousError: extra.previousError }),
      images: extra.screenshot ? [extra.screenshot] : undefined,
      maxTokens: MAX_TOKENS,
      schema: RepairSchema,
      label: 'test repair',
    }, this.retry);
    return { ...result, code: ensurePlaywrightImport(extractCode(result.code)) };
  }

  private async write(prompt: string): Promise<string> {
    return ensurePlaywrightImport(await completeCode(this.client, { prompt, maxTokens: MAX_TOKENS }, this.retry));
  }
}
