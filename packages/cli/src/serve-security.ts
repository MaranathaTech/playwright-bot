import { randomBytes, timingSafeEqual } from 'crypto';
import { z } from 'zod';
import type { DeepPartial, PlaywrightBotConfig } from '@playwright-ai-bot/core';

export function generateToken(): string {
  return randomBytes(32).toString('base64url');
}

const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/** Browsers always send Origin on WebSocket upgrades; non-browser clients usually don't. */
export function isOriginAllowed(origin: string | undefined, allowedOrigins: string[]): boolean {
  if (origin === undefined) return true;
  return LOCAL_ORIGIN.test(origin) || allowedOrigins.includes(origin);
}

export function isAuthorizedRequest(requestUrl: string | undefined, token: string): boolean {
  if (!requestUrl) return false;
  const provided = new URL(requestUrl, 'http://localhost').searchParams.get('token') ?? '';
  const a = Buffer.from(provided);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

const httpUrl = z.string().url().refine((u) => /^https?:$/.test(new URL(u).protocol), 'url must use http or https');

// Clients may only tune exploration; anything that runs code (auth.setupScript), writes files
// (output) or changes where data is sent (ai) stays under the server's own config file.
const ClientConfigSchema = z.object({
  explore: z.object({
    depth: z.union([z.literal(1), z.literal(2)]),
    maxPages: z.number().int().min(1).max(500),
    maxStepsPerFlow: z.number().int().min(1).max(50),
    strategy: z.enum(['bfs', 'dfs']),
    include: z.array(z.string().max(500)).max(50),
    exclude: z.array(z.string().max(500)).max(50),
    personas: z.object({
      enabled: z.boolean(),
      maxPersonas: z.number().int().min(1).max(10),
      maxJourneysPerPersona: z.number().int().min(0).max(20),
      kinds: z.array(z.enum(['happy', 'edge', 'negative'])),
    }).partial().strip(),
  }).partial().strip(),
  jury: z.object({
    enabled: z.boolean(),
    judges: z.array(z.enum(['qa-lead', 'ux', 'accessibility', 'security'])),
    minScore: z.number().min(0).max(10),
    maxRevisions: z.number().int().min(0).max(3),
    reviewAppModel: z.boolean(),
    reviewTests: z.boolean(),
  }).partial().strip(),
  browser: z.object({ headed: z.boolean() }).partial().strip(),
}).partial().strip();

const StartPayloadSchema = z.object({
  url: httpUrl,
  config: ClientConfigSchema.default({}),
});

export interface StartPayload {
  url: string;
  config: DeepPartial<PlaywrightBotConfig>;
}

export function parseStartPayload(raw: unknown): StartPayload {
  const parsed = StartPayloadSchema.parse(raw);
  return { url: parsed.url, config: parsed.config as DeepPartial<PlaywrightBotConfig> };
}
