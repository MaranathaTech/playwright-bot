import type { ScenarioKind } from './ai/provider.js';
import type { JudgeSpec } from './judge/jury.js';

export interface PersonaSettings {
  /** At depth 2, infer personas from the crawl and explore their journeys */
  enabled: boolean;
  /** Maximum personas to explore */
  maxPersonas: number;
  /** Maximum journeys per persona */
  maxJourneysPerPersona: number;
  /** Journey kinds to explore */
  kinds: ScenarioKind[];
  /** Screenshots sent to the vision model when building the app model */
  maxScreenshots: number;
  /** Edge/negative variants derived from each successful happy journey (0 disables) */
  maxVariantsPerJourney: number;
}

export interface VerificationSettings {
  /** Independently verify each journey's claimed outcome with a separate vision check */
  enabled: boolean;
  /** Also verify every step's expectation (one extra model call per step) */
  steps: boolean;
  /** Verdicts below this confidence (0-1) count as "not verified" */
  minConfidence: number;
  /** Use a different provider/model for verification than for exploration */
  ai?: Partial<PlaywrightBotConfig['ai']>;
}

export interface JurySettings {
  /** Review the app model and generated tests with a panel of expert AI judges */
  enabled: boolean;
  /** Use a different provider/model for judges than for generation (reduces self-preference bias) */
  ai?: Partial<PlaywrightBotConfig['ai']>;
  /** Built-in judges ('qa-lead', 'ux', 'accessibility', 'security') or custom { id, title, focus } */
  judges: JudgeSpec[];
  /** Minimum average score (0-10) to accept */
  minScore: number;
  /** Reject whenever any judge reports a critical issue */
  vetoOnCritical: boolean;
  /** Revision rounds using the jury's feedback before giving up */
  maxRevisions: number;
  reviewAppModel: boolean;
  reviewTests: boolean;
}

export interface ExecutionSettings {
  /** Run each generated spec against the app and repair failures (executes real actions on the site) */
  enabled: boolean;
  /** Repair rounds per failing test before it is marked test.fixme */
  maxRepairs: number;
  /** Timeout for one Playwright invocation */
  timeoutMs: number;
  workers: number;
}

export interface PlaywrightBotConfig {
  /** Base URL to start exploring */
  baseUrl: string;

  /** AI provider configuration */
  ai: {
    /** AI provider to use */
    provider: 'anthropic' | 'openai' | 'ollama';
    /** Model name */
    model?: string;
    /** API key (reads from env if not set) */
    apiKey?: string;
    /** Base URL for ollama or custom endpoints */
    baseUrl?: string;
  };

  /** Exploration settings */
  explore: {
    /** Exploration depth: 1 = page-level analysis, 2 = interactive flow exploration */
    depth: 1 | 2;
    /** Maximum pages to explore */
    maxPages: number;
    /** Maximum steps per flow (depth 2 only) */
    maxStepsPerFlow: number;
    /** Crawl strategy */
    strategy: 'bfs' | 'dfs';
    /** URL patterns to include (regex strings) */
    include?: string[];
    /** URL patterns to exclude (regex strings) */
    exclude?: string[];
    /** Persona-driven journey exploration (depth 2 only) */
    personas: PersonaSettings;
    /** Independent vision verification of flow outcomes (depth 2 only) */
    verification: VerificationSettings;
  };

  /** Browser settings */
  browser: {
    /** Show browser window */
    headed: boolean;
    /** Viewport width */
    viewportWidth: number;
    /** Viewport height */
    viewportHeight: number;
    /** Navigation timeout in ms */
    timeout: number;
  };

  /** Authentication */
  auth?: {
    /** Path to storageState.json */
    storageState?: string;
    /** Login credentials */
    credentials?: {
      usernameSelector: string;
      passwordSelector: string;
      submitSelector: string;
      username: string;
      password: string;
      loginUrl: string;
    };
    /** Custom setup script path */
    setupScript?: string;
  };

  /** Expert AI jury that reviews and revises AI output */
  jury: JurySettings;

  /** Execute generated tests and repair the failing ones */
  execution: ExecutionSettings;

  /** Output settings */
  output: {
    /** Directory for generated test files */
    dir: string;
    /** Also save exploration report JSON */
    saveReport: boolean;
  };
}

export const defaultConfig: PlaywrightBotConfig = {
  baseUrl: '',
  ai: {
    provider: 'anthropic',
  },
  explore: {
    depth: 1,
    maxPages: 20,
    maxStepsPerFlow: 10,
    strategy: 'bfs',
    personas: {
      enabled: true,
      maxPersonas: 3,
      maxJourneysPerPersona: 4,
      kinds: ['happy', 'edge', 'negative'],
      maxScreenshots: 4,
      maxVariantsPerJourney: 1,
    },
    verification: {
      enabled: true,
      steps: false,
      minConfidence: 0.6,
    },
  },
  browser: {
    headed: false,
    viewportWidth: 1280,
    viewportHeight: 720,
    timeout: 30_000,
  },
  jury: {
    enabled: true,
    judges: ['qa-lead', 'ux', 'accessibility', 'security'],
    minScore: 7,
    vetoOnCritical: true,
    maxRevisions: 1,
    reviewAppModel: true,
    reviewTests: true,
  },
  execution: {
    enabled: false,
    maxRepairs: 2,
    timeoutMs: 300_000,
    workers: 1,
  },
  output: {
    dir: './tests/generated',
    saveReport: true,
  },
};

/** Deeply partial config type for defineConfig */
export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K];
};

export function defineConfig(config: DeepPartial<PlaywrightBotConfig>): PlaywrightBotConfig {
  return {
    ...defaultConfig,
    ...config,
    ai: { ...defaultConfig.ai, ...config.ai },
    explore: {
      ...defaultConfig.explore,
      ...config.explore,
      personas: { ...defaultConfig.explore.personas, ...config.explore?.personas },
      verification: { ...defaultConfig.explore.verification, ...config.explore?.verification },
    },
    browser: { ...defaultConfig.browser, ...config.browser },
    jury: { ...defaultConfig.jury, ...config.jury },
    execution: { ...defaultConfig.execution, ...config.execution },
    output: { ...defaultConfig.output, ...config.output },
  } as PlaywrightBotConfig;
}
