import { defineConfig } from '@playwright-ai-bot/core';
import type { DeepPartial, PlaywrightBotConfig } from '@playwright-ai-bot/core';

/** CLI flags shared by commands that explore; every field is undefined unless the user passed it. */
export interface CliConfigOptions {
  provider?: string;
  model?: string;
  depth?: string;
  maxPages?: string;
  include?: string;
  exclude?: string;
  headed?: boolean;
  authState?: string;
  output?: string;
  runTests?: boolean;
}

function parseCount(value: string | undefined, flag: string): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`--${flag} must be a positive whole number, got "${value}"`);
  return n;
}

const list = (value: string | undefined) => value?.split(',').map((s) => s.trim()).filter(Boolean);
const defined = <T extends object>(obj: T) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;

/**
 * Merges config file and flags. A flag overrides the file only when it was actually passed, so
 * `depth: 2` in playwright-bot.config.ts is not silently replaced by a CLI default.
 */
export function buildCliConfig(
  url: string,
  options: CliConfigOptions,
  fileConfig: DeepPartial<PlaywrightBotConfig> | undefined,
  pinned: DeepPartial<PlaywrightBotConfig> = {},
): PlaywrightBotConfig {
  const depth = parseCount(options.depth, 'depth');
  if (depth !== undefined && depth !== 1 && depth !== 2) throw new Error(`--depth must be 1 or 2, got "${options.depth}"`);

  return defineConfig({
    ...fileConfig,
    baseUrl: url,
    ai: { ...fileConfig?.ai, ...defined({ provider: options.provider as PlaywrightBotConfig['ai']['provider'] | undefined, model: options.model }) },
    explore: {
      ...fileConfig?.explore,
      ...defined({ depth: depth as 1 | 2 | undefined, maxPages: parseCount(options.maxPages, 'max-pages'), include: list(options.include), exclude: list(options.exclude) }),
      ...pinned.explore,
    },
    browser: { ...fileConfig?.browser, ...defined({ headed: options.headed }) },
    auth: { ...fileConfig?.auth, ...defined({ storageState: options.authState }) },
    execution: { ...fileConfig?.execution, ...(options.runTests ? { enabled: true } : {}) },
    output: { ...fileConfig?.output, ...defined({ dir: options.output }) },
  });
}
