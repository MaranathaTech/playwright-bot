import type { ModelClient } from '../ai/model-client.js';
import type { AppModel, AppModelBudget, PageAnalysis, PageSummary, UserFlow } from '../ai/provider.js';
import { AppModelSchema } from '../ai/provider.js';
import { completeJson } from '../ai/structured.js';
import type { TestAuthor } from '../codegen/test-author.js';
import type { GeneratedTest } from '../codegen/test-writer.js';
import { markFixme, toCommentLines } from '../codegen/playwright-code.js';
import { describeTestContext, enteredInput } from '../codegen/test-context.js';
import { deliberateAndRevise } from '../judge/jury.js';
import type { Jury, ReviewedResult, Verdict } from '../judge/jury.js';
import { buildAppModelRevisionPrompt, formatIssues } from '../judge/prompts.js';
import { renderPageSummaries } from '../ai/prompts/app-model.js';

export interface QualityPanelOptions {
  maxRevisions: number;
  reviewAppModel: boolean;
  reviewTests: boolean;
  /** Minimum average score, shown in annotations of rejected tests */
  minScore?: number;
}



/** Puts AI output in front of the expert jury and revises it with their feedback. */
export class QualityPanel {
  constructor(
    private client: ModelClient,
    private jury: Jury,
    private author: TestAuthor,
    readonly options: QualityPanelOptions,
  ) {}

  reviewAppModel(
    appModel: AppModel,
    pages: PageSummary[],
    budget: AppModelBudget,
    screenshots: Buffer[] = [],
  ): Promise<ReviewedResult<AppModel>> {
    const context = `${renderPageSummaries(pages)}\n\nSign-in available: ${budget.hasAuth ? 'yes' : 'no'}. Budget: up to ${budget.maxPersonas} personas, ${budget.maxJourneysPerPersona} journeys each.`;
    return deliberateAndRevise(appModel, {
      review: (model) => this.jury.deliberate({ kind: 'app-model', appModel: model, context, images: screenshots }),
      revise: (model, verdict) => completeJson(this.client, {
        prompt: buildAppModelRevisionPrompt(model, verdict, pages, budget),
        maxTokens: 8192,
        schema: AppModelSchema,
        label: 'app model revision',
      }),
      maxRevisions: this.options.maxRevisions,
    });
  }

  /** Reviews each test in order; a failed review keeps the test as generated and records why. */
  async reviewTests(tests: GeneratedTest[], onReview?: (test: GeneratedTest) => void): Promise<GeneratedTest[]> {
    const reviewed: GeneratedTest[] = [];
    for (const test of tests) {
      let result: GeneratedTest;
      try {
        const { value, verdict, revisions, reviewError } = await this.reviewTest(test.code, test.origin);
        result = {
          ...test,
          code: value,
          review: { accepted: verdict.accepted, averageScore: verdict.averageScore, revisions, issueCount: verdict.issues.length },
          reviewError,
        };
      } catch (err) {
        result = { ...test, reviewError: err instanceof Error ? err.message : String(err) };
      }
      reviewed.push(result);
      onReview?.(result);
    }
    return reviewed;
  }

  async reviewTest(code: string, source: PageAnalysis | UserFlow): Promise<ReviewedResult<string>> {
    const context = describeTestContext(source);
    const origin = 'elementAnalysis' in source ? 'page' as const : 'flow' as const;
    const hasInput = enteredInput(source);
    const result = await deliberateAndRevise(code, {
      review: (current) => this.jury.deliberate({ kind: 'test', code: current, context, origin, hasInput }),
      revise: (current, verdict) => this.author.revise(current, verdict, context),
      maxRevisions: this.options.maxRevisions,
    });
    if (result.verdict.accepted) return result;
    // A vetoed test has a critical defect (e.g. unobserved assertions), so it must not run as a live test.
    const body = result.verdict.vetoed ? markFixme(result.value) : result.value;
    return { ...result, value: annotateRejectedTest(body, result.verdict, this.options.minScore ?? 7, result.revisionError ?? result.reviewError) };
  }
}

export function annotateRejectedTest(code: string, verdict: Verdict, minScore: number, revisionError?: string): string {
  const header = `// playwright-bot jury: NOT ACCEPTED (average ${verdict.averageScore.toFixed(1)}/10, minimum ${minScore}${verdict.vetoed ? ', vetoed by a critical issue; marked test.fixme' : ''})`;
  const notes = revisionError ? [`revision failed: ${revisionError}`] : [];
  const lines = toCommentLines([...notes, formatIssues(verdict)].join('\n'));
  return [header, ...lines, '', code].join('\n');
}
