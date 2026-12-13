import type { Page } from 'playwright-core';
import { PageCapture } from '../browser/page-capture.js';
import type { CaptureResult } from '../browser/page-capture.js';
import { Interaction } from '../browser/interaction.js';
import type { AIProvider, ActionDecision, FlowOutcome, FlowStep, ScenarioKind, StepVerdict, UserFlow } from '../ai/provider.js';
import type { RunControl } from './run-control.js';
import { summarizeChange } from './observation.js';
import type { StepVerifier } from './step-verifier.js';
import { SUCCESSFUL_OUTCOMES, deriveSuccess } from './flow-success.js';

export interface FlowExplorerOptions {
  maxSteps: number;
  /** Per-action timeout in ms */
  actionTimeout?: number;
  /** Crawl include/exclude rules applied to AI navigation */
  isAllowed?: (url: string) => boolean;
  /** Independent check of the claimed outcome (and of each step when verifySteps is on) */
  verifier?: StepVerifier;
  verifySteps?: boolean;
  /** Verdicts below this confidence count as "not verified" (default 0.6) */
  minConfidence?: number;
  /** Called when the verifier fails; the claim is then left unverified */
  onVerifyError?: (error: Error) => void;
}

export interface FlowRunOptions {
  control?: RunControl;
  /** What success should look like; verified against the final page when a verifier is set */
  expectedOutcome?: string;
  /** Journey kind, which decides which outcome counts as success */
  kind?: ScenarioKind;
}

export class FlowExplorer {
  private capture = new PageCapture();
  private interaction: Interaction;

  constructor(
    private provider: AIProvider,
    private options: FlowExplorerOptions = { maxSteps: 10 },
  ) {
    this.interaction = new Interaction({ timeout: options.actionTimeout, isAllowed: options.isAllowed });
  }

  async explore(page: Page, objective: string, run: FlowRunOptions = {}): Promise<UserFlow> {
    const { control, expectedOutcome, kind } = run;
    const steps: FlowStep[] = [];
    const startUrl = page.url();
    let current = await this.capture.capture(page);
    // The verifier compares the page right before the last action with the final page, not the landing page.
    let beforeLast = current;
    let outcome: FlowOutcome = 'incomplete';
    let evidence: string | undefined;

    for (let i = 0; i < this.options.maxSteps; i++) {
      await control?.waitWhilePaused();
      if (control?.isStopped) {
        outcome = 'stopped';
        break;
      }

      const decision = await this.provider.decideNextAction(current.screenshot, current.ariaSnapshot, steps, objective);
      if (control?.isStopped) {
        outcome = 'stopped';
        break;
      }
      if (decision.flowComplete || decision.action === 'done') {
        outcome = decision.outcome === 'in_progress' ? 'incomplete' : decision.outcome;
        evidence = decision.observedEvidence || undefined;
        break;
      }

      const result = await this.interaction.perform(page, decision);
      const after = await this.capture.capture(page);
      const step = toStep(decision, current, after, result.error);
      if (this.options.verifySteps && decision.expectation && !result.error) {
        step.verification = await this.tryVerify(decision.expectation, current, after);
      }
      steps.push(step);
      beforeLast = current;
      current = after;
    }

    // Never verify the explorer's own evidence: check the planned outcome, else the objective itself.
    const claim = expectedOutcome || `The objective was accomplished: ${objective}`;
    const outcomeVerification = SUCCESSFUL_OUTCOMES.includes(outcome)
      ? await this.tryVerify(claim, beforeLast, current)
      : undefined;
    const { success, verified, suspectedDefect } = deriveSuccess(outcome, outcomeVerification, this.options.minConfidence ?? 0.6, kind);

    return {
      name: objective,
      startUrl,
      steps,
      endUrl: page.url(),
      success,
      outcome,
      evidence,
      finalAriaSnapshot: current.ariaSnapshot,
      outcomeVerification,
      verified,
      ...(suspectedDefect ? { suspectedDefect } : {}),
    };
  }

  /** A verifier failure leaves the claim unverified rather than failing the flow, and is reported. */
  private async tryVerify(expectation: string, before: CaptureResult, after: CaptureResult): Promise<StepVerdict | undefined> {
    if (!this.options.verifier) return undefined;
    try {
      return await this.options.verifier.verify({ expectation, before, after });
    } catch (err) {
      this.options.onVerifyError?.(err instanceof Error ? err : new Error(String(err)));
      return undefined;
    }
  }
}

function toStep(decision: ActionDecision, before: CaptureResult, after: CaptureResult, error?: string): FlowStep {
  return {
    action: decision.action,
    selector: decision.selector,
    value: decision.value,
    reasoning: decision.reasoning,
    expectation: decision.expectation || undefined,
    error,
    afterUrl: after.url,
    observed: summarizeChange(before, after),
    screenshot: before.screenshot,
    ariaSnapshot: before.ariaSnapshot,
    url: before.url,
    timestamp: Date.now(),
  };
}
