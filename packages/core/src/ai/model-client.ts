export interface CompletionRequest {
  prompt: string;
  images?: Buffer[];
  maxTokens: number;
  /** Ask the backend for a JSON-only response where it supports one */
  json?: boolean;
  /** Sampling temperature; omit for the backend default */
  temperature?: number;
}

/** The only thing a model backend implements; prompts and parsing live above this layer. */
export interface ModelClient {
  completeText(req: CompletionRequest): Promise<string>;
}

export interface ModelClientConfig {
  provider: 'anthropic' | 'openai' | 'ollama';
  model?: string;
  apiKey?: string;
  baseUrl?: string;
}

export async function createModelClient(config: ModelClientConfig): Promise<ModelClient> {
  switch (config.provider) {
    case 'anthropic': {
      const { AnthropicClient } = await import('./clients/anthropic-client.js');
      return new AnthropicClient(config.apiKey, config.model);
    }
    case 'openai': {
      const { OpenAICompatibleClient } = await import('./clients/openai-client.js');
      return new OpenAICompatibleClient({ apiKey: config.apiKey, model: config.model ?? 'gpt-4o', jsonMode: true });
    }
    case 'ollama': {
      const { OpenAICompatibleClient } = await import('./clients/openai-client.js');
      return new OpenAICompatibleClient({
        baseURL: config.baseUrl ?? 'http://localhost:11434/v1',
        apiKey: 'ollama',
        model: config.model ?? 'llava',
        jsonMode: false,
      });
    }
    default:
      throw new Error(`Unknown AI provider: ${String(config.provider)}`);
  }
}
