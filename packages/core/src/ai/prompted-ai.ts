import type { ModelClient, ModelClientConfig } from './model-client.js';
import { createModelClient } from './model-client.js';
import { completeJson } from './structured.js';
import type {
  AIProvider, ActionDecision, AppModel, AppModelBudget, FlowStep,
  Journey, PageElementAnalysis, PageSummary, UserFlow,
} from './provider.js';
import { ActionDecisionSchema, AppModelSchema, JourneySchema, PageElementAnalysisSchema } from './provider.js';

const VariantsSchema = z.object({ journeys: z.array(JourneySchema).default([]) });
import { buildAppModelPrompt } from './prompts/app-model.js';
import { buildElementDiscoveryPrompt } from './prompts/element-discovery.js';
import { buildFlowDiscoveryPrompt } from './prompts/flow-discovery.js';
import { buildVariantPrompt } from './prompts/variants.js';
import { z } from 'zod';

/** The exploration AI (page analysis, next action, app model) as provider-agnostic prompts over any ModelClient. */
export class PromptedAI implements AIProvider {
  constructor(private client: ModelClient) {}

  analyzePageElements(screenshot: Buffer, ariaSnapshot: string, url: string): Promise<PageElementAnalysis> {
    return completeJson(this.client, {
      prompt: buildElementDiscoveryPrompt(ariaSnapshot, url),
      images: [screenshot],
      maxTokens: 4096,
      schema: PageElementAnalysisSchema,
      label: `page analysis (${url})`,
    });
  }

  decideNextAction(screenshot: Buffer, ariaSnapshot: string, history: FlowStep[], objective: string): Promise<ActionDecision> {
    return completeJson(this.client, {
      prompt: buildFlowDiscoveryPrompt(ariaSnapshot, history, objective),
      images: [screenshot],
      maxTokens: 1024,
      schema: ActionDecisionSchema,
      label: 'next action',
    });
  }

  synthesizeAppModel(pages: PageSummary[], screenshots: Buffer[], budget: AppModelBudget): Promise<AppModel> {
    return completeJson(this.client, {
      prompt: buildAppModelPrompt(pages, budget),
      images: screenshots,
      maxTokens: 8192,
      schema: AppModelSchema,
      label: 'app model',
    });
  }

  async deriveVariants(flow: UserFlow, max: number, existing: Pick<Journey, 'name' | 'objective'>[] = []): Promise<Journey[]> {
    const { journeys } = await completeJson(this.client, {
      prompt: buildVariantPrompt(flow, max, existing),
      maxTokens: 4096,
      schema: VariantsSchema,
      label: `variants of ${flow.name}`,
    });
    return journeys;
  }
}

export type ProviderConfig = ModelClientConfig;

export async function createProvider(config: ProviderConfig): Promise<AIProvider> {
  return new PromptedAI(await createModelClient(config));
}
