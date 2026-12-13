import { ZodError } from 'zod';
import type { ZodType, ZodTypeDef } from 'zod';
import type { ModelClient } from './model-client.js';

export interface RetryOptions {
  maxAttempts?: number;
  delay?: (ms: number) => Promise<void>;
}

export interface JsonRequest<T> {
  prompt: string;
  images?: Buffer[];
  maxTokens: number;
  schema: ZodType<T, ZodTypeDef, unknown>;
  /** Names the call in error messages */
  label?: string;
  temperature?: number;
}

const DEFAULT_ATTEMPTS = 3;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function extractJson(text: string): string {
  const trimmed = text.trim();
  try {
    JSON.parse(trimmed);
    return trimmed;
  } catch {
    // Not bare JSON; fall back to a fenced block or the outermost braces.
  }
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenced) return fenced[1].trim();
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  return first !== -1 && last > first ? text.slice(first, last + 1) : text;
}

export function extractCode(text: string): string {
  const fenced = text.match(/```(?:typescript|ts|javascript|js)?\s*([\s\S]*?)```/);
  return (fenced ? fenced[1] : text).trim();
}

class InvalidResponseError extends Error {}

function describeInvalid(err: unknown): string {
  if (err instanceof ZodError) {
    return err.issues.slice(0, 8).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
  }
  return err instanceof Error ? err.message : String(err);
}

/**
 * Requests JSON and validates it. Transport errors are retried with backoff;
 * invalid responses are retried immediately with the validation errors appended.
 */
export async function completeJson<T>(client: ModelClient, req: JsonRequest<T>, options: RetryOptions = {}): Promise<T> {
  const maxAttempts = options.maxAttempts ?? DEFAULT_ATTEMPTS;
  const delay = options.delay ?? sleep;
  let prompt = req.prompt;
  let lastError: unknown;
  let lastInvalid: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let text: string;
    try {
      text = await client.completeText({ prompt, images: req.images, maxTokens: req.maxTokens, json: true, temperature: req.temperature });
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts) await delay(1000 * attempt);
      continue;
    }

    try {
      return parseWith(req.schema, text);
    } catch (err) {
      lastError = err;
      lastInvalid = err;
      prompt = `${req.prompt}\n\nYour previous response was invalid (${describeInvalid(err)}). Respond again with ONLY a JSON object that matches the requested schema exactly.`;
    }
  }

  const isInvalid = (e: unknown) => e instanceof InvalidResponseError || e instanceof ZodError;
  const reason = isInvalid(lastError)
    ? `invalid response: ${describeInvalid(lastError)}`
    : `${describeInvalid(lastError)}${lastInvalid ? ` (earlier invalid response: ${describeInvalid(lastInvalid)})` : ''}`;
  throw new Error(`${req.label ?? 'AI request'} failed after ${maxAttempts} attempts: ${reason}`, { cause: lastError });
}

function parseWith<T>(schema: ZodType<T, ZodTypeDef, unknown>, text: string): T {
  let data: unknown;
  try {
    data = JSON.parse(extractJson(text));
  } catch {
    throw new InvalidResponseError('response was not valid JSON');
  }
  return schema.parse(data);
}

export async function completeCode(
  client: ModelClient,
  req: { prompt: string; maxTokens: number },
  options: RetryOptions = {},
): Promise<string> {
  const maxAttempts = options.maxAttempts ?? DEFAULT_ATTEMPTS;
  const delay = options.delay ?? sleep;
  for (let attempt = 1; ; attempt++) {
    try {
      return extractCode(await client.completeText({ prompt: req.prompt, maxTokens: req.maxTokens }));
    } catch (err) {
      if (attempt >= maxAttempts) throw err;
      await delay(1000 * attempt);
    }
  }
}
