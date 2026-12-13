import { z } from 'zod';
import type { ModelClient } from '../ai/model-client.js';
import type { AppModel } from '../ai/provider.js';
import { lenientEnum } from '../ai/provider.js';
import { completeJson } from '../ai/structured.js';
import type { RetryOptions } from '../ai/structured.js';
import { buildJudgePrompt } from './prompts.js';

export type BuiltInJudge = 'qa-lead' | 'ux' | 'accessibility' | 'security';

export type JuryArtifact =
  | { kind: 'app-model'; appModel: AppModel; context: string; images?: Buffer[] }
  | { kind: 'test'; code: string; context: string; origin: 'page' | 'flow'; hasInput: boolean };

export interface JudgeProfile {
  id: string;
  title: string;
  /** What this expert scrutinizes */
  focus: string;
  /** Skip artifacts outside this expert's area; judges without it review everything */
  appliesTo?: (artifact: JuryArtifact) => boolean;
}

export const BUILT_IN_JUDGES: Record<BuiltInJudge, JudgeProfile> = {
  'qa-lead': {
    id: 'qa-lead',
    title: 'QA lead',
    focus: 'Coverage of the important user goals across happy, edge and negative paths; whether expected outcomes and assertions are concrete, observable and correct; flakiness (fixed waits, order dependence, shared data); missing high-risk journeys.',
  },
  ux: {
    id: 'ux',
    title: 'UX researcher',
    focus: 'Whether personas are realistic and distinct, journeys reflect what those users actually try to do, and tests verify what a user would perceive (visible text, navigation, feedback) rather than implementation details.',
    appliesTo: (a) => a.kind === 'app-model' || a.origin === 'flow',
  },
  accessibility: {
    id: 'accessibility',
    title: 'Accessibility specialist',
    focus: 'Use of accessible, role- and label-based locators; whether journeys and tests cover keyboard use, accessible names, error announcements and focus handling where relevant; anything that would only work for mouse users.',
  },
  security: {
    id: 'security',
    title: 'Security engineer',
    focus: 'Authentication and authorization negative cases, input validation, safe test data (no real credentials, no hardcoded secrets), and actions that would be destructive against a real environment (deleting accounts, payments, mass emails).',
    appliesTo: (a) => a.kind === 'app-model' || a.hasInput,
  },
};

export type JudgeSpec = BuiltInJudge | JudgeProfile;

export function resolveJudges(specs: JudgeSpec[]): JudgeProfile[] {
  return specs.map((s) => (typeof s === 'string' ? BUILT_IN_JUDGES[s] : s));
}

const SeveritySchema = z.preprocess(
  (v) => (typeof v === 'string' ? v.replace(/[^a-z\s-]/gi, '').trim() : v),
  lenientEnum(['critical', 'major', 'minor'], {
  blocker: 'critical', severe: 'critical', high: 'major', important: 'major', medium: 'major',
  low: 'minor', nit: 'minor', trivial: 'minor', suggestion: 'minor',
  }),
).catch('major');

const ScoreSchema = z.union([z.number(), z.string().trim().min(1)])
  .pipe(z.coerce.number())
  .transform((n) => Math.min(10, Math.max(0, n)));

export const COVERAGE_GAP = 'coverage-gap';

const IssueSchema = z.object({
  severity: SeveritySchema,
  target: z.string().default(''),
  message: z.string(),
  suggestion: z.string().optional(),
}).transform((issue) => (issue.target.trim().toLowerCase() === COVERAGE_GAP
  // Requests for journeys the evidence cannot support are advisory: they must never veto or drive revisions.
  ? { ...issue, target: COVERAGE_GAP, severity: 'minor' as const }
  : issue));

export const CritiqueSchema = z.object({
  issues: z.array(IssueSchema).default([]),
  score: ScoreSchema,
  accept: z.boolean(),
});

export type Critique = z.infer<typeof CritiqueSchema>;
export type Severity = Critique['issues'][number]['severity'];
export type JuryIssue = Critique['issues'][number] & { judge: string };

export interface JuryPolicy {
  /** Minimum average score (0-10) to accept */
  minScore: number;
  /** Reject whenever any judge reports a critical issue */
  vetoOnCritical: boolean;
}

export interface Verdict {
  accepted: boolean;
  averageScore: number;
  vetoed: boolean;
  acceptVotes: number;
  issues: JuryIssue[];
  critiques: { judge: string; critique: Critique }[];
  failedJudges: string[];
}


const SEVERITY_RANK: Record<Severity, number> = { critical: 0, major: 1, minor: 2 };
const MAX_ISSUES = 10;

function issueKey(message: string): string {
  return message.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

export function aggregateVerdict(
  critiques: { judge: string; critique: Critique }[],
  policy: JuryPolicy,
  failedJudges: string[] = [],
): Verdict {
  const averageScore = critiques.reduce((sum, c) => sum + c.critique.score, 0) / critiques.length;
  const seen = new Set<string>();
  const issues = critiques
    .flatMap(({ judge, critique }) => critique.issues.map((issue) => ({ ...issue, judge })))
    .sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity])
    .filter((issue) => {
      const key = issueKey(issue.message);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, MAX_ISSUES);
  // A critical issue only vetoes when the judge who raised it also voted to reject.
  const vetoed = policy.vetoOnCritical && critiques.some(({ critique }) =>
    !critique.accept && critique.issues.some((i) => i.severity === 'critical'));

  return {
    accepted: !vetoed && averageScore >= policy.minScore,
    averageScore,
    vetoed,
    acceptVotes: critiques.filter((c) => c.critique.accept).length,
    issues,
    critiques,
    failedJudges,
  };
}

/** A panel of independent expert judges that score an artifact and report issues. */
export class Jury {
  constructor(
    private client: ModelClient,
    private judges: JudgeProfile[],
    private policy: JuryPolicy,
    private retry: RetryOptions = {},
  ) {
    if (judges.length === 0) throw new Error('A jury needs at least one judge');
  }

  async deliberate(artifact: JuryArtifact): Promise<Verdict> {
    const applicable = this.judges.filter((j) => j.appliesTo?.(artifact) ?? true);
    const panel = applicable.length > 0 ? applicable : this.judges;
    const images = artifact.kind === 'app-model' ? artifact.images : undefined;
    const results = await Promise.allSettled(panel.map((judge) =>
      completeJson(this.client, {
        prompt: buildJudgePrompt(judge, artifact),
        images,
        maxTokens: 2048,
        schema: CritiqueSchema,
        label: `${judge.title} review`,
        temperature: 0,
      }, this.retry)));

    const critiques: { judge: string; critique: Critique }[] = [];
    const failed: string[] = [];
    results.forEach((r, i) => {
      if (r.status === 'fulfilled') critiques.push({ judge: panel[i].id, critique: r.value });
      else failed.push(panel[i].id);
    });
    if (critiques.length === 0) {
      throw new Error(`All ${panel.length} judges failed to review the ${artifact.kind}`);
    }
    if (critiques.length < Math.ceil(panel.length / 2)) {
      throw new Error(`Only ${critiques.length} of ${panel.length} judges responded; not enough for a verdict on the ${artifact.kind}`);
    }
    return aggregateVerdict(critiques, this.policy, failed);
  }
}

export interface ReviseLoop<T> {
  review: (value: T) => Promise<Verdict>;
  revise: (value: T, verdict: Verdict) => Promise<T>;
  maxRevisions: number;
}

export interface ReviewedResult<T> {
  value: T;
  verdict: Verdict;
  revisions: number;
  revisionError?: string;
  reviewError?: string;
}

/** Reviews, then revises with the jury's feedback until accepted or out of rounds; keeps the best-scoring version (newest wins ties). */
export async function deliberateAndRevise<T>(initial: T, loop: ReviseLoop<T>): Promise<ReviewedResult<T>> {
  let current = initial;
  let verdict = await loop.review(current);
  let best = { value: current, verdict };
  let revisions = 0;

  while (!verdict.accepted && revisions < loop.maxRevisions) {
    try {
      current = await loop.revise(current, verdict);
    } catch (err) {
      return { ...best, revisions, revisionError: err instanceof Error ? err.message : String(err) };
    }
    revisions++;
    try {
      verdict = await loop.review(current);
    } catch (err) {
      return { ...best, revisions, reviewError: err instanceof Error ? err.message : String(err) };
    }
    if (verdict.accepted || verdict.averageScore >= best.verdict.averageScore) best = { value: current, verdict };
  }

  return { ...best, revisions };
}
