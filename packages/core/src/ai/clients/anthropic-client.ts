import Anthropic from '@anthropic-ai/sdk';
import type { CompletionRequest, ModelClient } from '../model-client.js';

const DEFAULT_MODEL = 'claude-sonnet-4-5-20250929';

export class AnthropicClient implements ModelClient {
  private client: Anthropic;
  private model: string;

  constructor(apiKey?: string, model?: string) {
    this.client = new Anthropic({ apiKey });
    this.model = model ?? DEFAULT_MODEL;
  }

  async completeText(req: CompletionRequest): Promise<string> {
    const response = await this.client.messages.create({
      model: this.model,
      max_tokens: req.maxTokens,
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
      messages: [{
        role: 'user',
        content: [
          ...(req.images ?? []).map((img) => ({
            type: 'image' as const,
            source: { type: 'base64' as const, media_type: 'image/png' as const, data: img.toString('base64') },
          })),
          { type: 'text' as const, text: req.prompt },
        ],
      }],
    });

    return response.content
      .filter((b): b is Anthropic.TextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('');
  }
}
