import type { FlowOutcome, ScenarioKind, StepVerdict } from '../ai/provider.js';

export const SUCCESSFUL_OUTCOMES: FlowOutcome[] = ['achieved', 'rejected_as_expected'];

export interface SuccessVerdict {
  success: boolean;
  verified: boolean | undefined;
  /** Set when the outcome contradicts the journey kind, which usually means the app misbehaved */
  suspectedDefect?: string;
}

const KIND_MISMATCH: Partial<Record<ScenarioKind, { required: FlowOutcome; defect: string }>> = {
  negative: { required: 'rejected_as_expected', defect: 'the app accepted input this negative journey expected it to reject' },
  happy: { required: 'achieved', defect: 'the app rejected a happy-path journey that should have succeeded' },
};

/**
 * The explorer's own outcome is the default; a confident independent verdict confirms or overrides it.
 * Low-confidence verdicts count as "not verified". Negative journeys must end rejected and happy ones
 * achieved; edge journeys and legacy flows accept either.
 */
export function deriveSuccess(
  outcome: FlowOutcome,
  verification: StepVerdict | undefined,
  minConfidence: number,
  kind?: ScenarioKind,
): SuccessVerdict {
  const confident = verification && verification.confidence >= minConfidence ? verification : undefined;
  const verified = confident?.met;
  if (!SUCCESSFUL_OUTCOMES.includes(outcome)) return { success: false, verified };

  const rule = kind ? KIND_MISMATCH[kind] : undefined;
  if (rule && outcome !== rule.required) return { success: false, verified, suspectedDefect: rule.defect };
  return { success: verified ?? true, verified };
}
