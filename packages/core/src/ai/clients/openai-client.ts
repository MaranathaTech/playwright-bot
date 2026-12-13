import OpenAI from 'openai';
import type { CompletionRequest, ModelClient } from '../model-client.js';

export interface OpenAICompatibleOptions {
  model: string;
  apiKey?: string;
  baseURL?: string;
  /** Backend supports response_format json_object; otherwise JSON is requested in the prompt */
  jsonMode: boolean;
}

/** OpenAI and any OpenAI-compatible endpoint (e.g. Ollama). */
export class OpenAICompatibleClient implements ModelClient {
  private client: OpenAI;

  constructor(private options: OpenAICompatibleOptions) {
    this.client = new OpenAI({ apiKey: options.apiKey, baseURL: options.baseURL });
  }

  async completeText(req: CompletionRequest): Promise<string> {
    const nativeJson = req.json && this.options.jsonMode;
    const prompt = req.json && !this.options.jsonMode
      ? `${req.prompt}\n\nIMPORTANT: Respond with ONLY valid JSON, no additional text.`
      : req.prompt;

    const response = await this.client.chat.completions.create({
      model: this.options.model,
      max_tokens: req.maxTokens,
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
      ...(nativeJson ? { response_format: { type: 'json_object' as const } } : {}),
      messages: [{
        role: 'user',
        content: [
          ...(req.images ?? []).map((img) => ({
            type: 'image_url' as const,
            image_url: { url: `data:image/png;base64,${img.toString('base64')}` },
          })),
          { type: 'text' as const, text: prompt },
        ],
      }],
    });

    return response.choices[0]?.message?.content ?? '';
  }
}
