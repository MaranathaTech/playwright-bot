import type { ModelClient, ModelClientConfig } from './ai/model-client.js';
import { createModelClient } from './ai/model-client.js';
import type { AIProvider } from './ai/provider.js';
import { PromptedAI } from './ai/prompted-ai.js';
import type { PlaywrightBotConfig } from './config.js';
import { TestAuthor } from './codegen/test-author.js';
import { Jury, resolveJudges } from './judge/jury.js';
import { QualityPanel } from './review/quality-panel.js';
import { VisionStepVerifier } from './explorer/step-verifier.js';
import type { StepVerifier } from './explorer/step-verifier.js';
import { PlaywrightCliRunner } from './run/spec-runner.js';
import type { SpecRunner } from './run/spec-runner.js';

export interface Runtime {
  client: ModelClient;
  provider: AIProvider;
  author: TestAuthor;
  /** Undefined when the jury is disabled */
  panel?: QualityPanel;
  /** Undefined when verification is disabled */
  verifier?: StepVerifier;
  /** Undefined unless execution is enabled */
  runner?: SpecRunner;
}

export interface RuntimeOptions {
  /** Model client factory; defaults to createModelClient */
  createClient?: (config: ModelClientConfig) => Promise<ModelClient>;
}

/** Composition root: one model client per run, shared by exploration, test authoring, and the jury. */
export async function createRuntime(config: PlaywrightBotConfig, options: RuntimeOptions = {}): Promise<Runtime> {
  const createClient = options.createClient ?? createModelClient;
  const client = await createClient(config.ai);
  const author = new TestAuthor(client);
  const { verification } = config.explore;
  return {
    client,
    provider: new PromptedAI(client),
    author,
    panel: await createPanel(config, client, author, createClient),
    runner: config.execution.enabled
      ? new PlaywrightCliRunner({
        baseUrl: config.baseUrl,
        workDir: config.output.dir,
        timeoutMs: config.execution.timeoutMs,
        workers: config.execution.workers,
        storageState: config.auth?.storageState,
      })
      : undefined,
    verifier: verification.enabled
      ? new VisionStepVerifier(verification.ai ? await createClient({ ...config.ai, ...verification.ai }) : client)
      : undefined,
  };
}

async function createPanel(
  config: PlaywrightBotConfig,
  client: ModelClient,
  author: TestAuthor,
  createClient: (config: ModelClientConfig) => Promise<ModelClient>,
): Promise<QualityPanel | undefined> {
  const { jury } = config;
  if (!jury.enabled || (!jury.reviewAppModel && !jury.reviewTests)) return undefined;
  const judgeClient = jury.ai ? await createClient({ ...config.ai, ...jury.ai }) : client;
  return new QualityPanel(
    client,
    new Jury(judgeClient, resolveJudges(jury.judges), { minScore: jury.minScore, vetoOnCritical: jury.vetoOnCritical }),
    author,
    { maxRevisions: jury.maxRevisions, reviewAppModel: jury.reviewAppModel, reviewTests: jury.reviewTests, minScore: jury.minScore },
  );
}
