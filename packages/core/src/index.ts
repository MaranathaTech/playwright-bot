// Supported public API. Everything else is internal and may change without notice.

// Configuration
export { defineConfig, defaultConfig } from './config.js';
export type {
  PlaywrightBotConfig, PersonaSettings, VerificationSettings, JurySettings, ExecutionSettings, DeepPartial,
} from './config.js';

// Running
export { createRuntime } from './runtime.js';
export type { Runtime, RuntimeOptions } from './runtime.js';
export { Explorer } from './explorer/explorer.js';
export type { ExplorationResult, ExplorerEvents, ExplorerDeps } from './explorer/explorer.js';
export { generateAndPersist, toSerializableReport } from './codegen/pipeline.js';
export type { PersistOptions, PersistResult, SerializableReport } from './codegen/pipeline.js';
export type { GeneratedTest, TestReview, GenerationFailure, TestSource } from './codegen/test-writer.js';

// Extension points: implement these to plug in other models, verifiers, judges, or runners
export { createModelClient } from './ai/model-client.js';
export type { ModelClient, CompletionRequest, ModelClientConfig } from './ai/model-client.js';
export type { AIProvider } from './ai/provider.js';
export type { StepVerifier, VerifyInput } from './explorer/step-verifier.js';
export type { SpecRunner, SpecFile, SpecResult } from './run/spec-runner.js';
export { SpecRunnerUnavailableError } from './run/spec-runner.js';
export { BUILT_IN_JUDGES } from './judge/jury.js';
export type { JudgeProfile, JudgeSpec, BuiltInJudge, Verdict, JuryIssue } from './judge/jury.js';

// Result types and schemas
export type {
  PageElementAnalysis, ActionDecision, PageAnalysis, UserFlow, FlowStep, FlowOutcome, StepVerdict,
  AppModel, AppModelBudget, Persona, Journey, ScenarioKind, PageSummary,
} from './ai/provider.js';
export {
  AppModelSchema, PersonaSchema, JourneySchema, ActionDecisionSchema, PageElementAnalysisSchema,
} from './ai/provider.js';

// Manifest and staleness checks
export { ManifestManager } from './codegen/manifest.js';
export type { ManifestEntry, Manifest } from './codegen/manifest.js';
export { urlToFilename } from './codegen/selector-strategy.js';
export { StalenessChecker } from './check/checker.js';
export type { CheckResult, CheckOptions } from './check/checker.js';
