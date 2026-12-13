import { describe, it, expect } from 'vitest';
import { aggregateVerdict, Jury, deliberateAndRevise, BUILT_IN_JUDGES, resolveJudges } from '../judge/jury.js';
import type { Critique, JudgeProfile, JuryPolicy, Verdict } from '../judge/jury.js';
import { CritiqueSchema } from '../judge/jury.js';
import type { CompletionRequest, ModelClient } from '../ai/model-client.js';

const policy: JuryPolicy = { minScore: 7, vetoOnCritical: true };
const critique = (score: number, issues: Critique['issues'] = [], accept = score >= 7): Critique => ({ score, accept, issues });
const judgeA: JudgeProfile = { id: 'qa-lead', title: 'QA lead', focus: 'coverage' };
const judgeB: JudgeProfile = { id: 'security', title: 'Security engineer', focus: 'security' };

/** Answers each judge by matching its title in the prompt. */
class JudgeClient implements ModelClient {
  requests: CompletionRequest[] = [];
  constructor(private answers: Record<string, string | Error>) {}
  async completeText(req: CompletionRequest): Promise<string> {
    this.requests.push(req);
    const key = Object.keys(this.answers).find((k) => req.prompt.includes(k));
    const answer = key ? this.answers[key] : new Error('no answer');
    if (answer instanceof Error) throw answer;
    return answer;
  }
}

describe('CritiqueSchema', () => {
  it('clamps scores into 0-10 and normalizes severities', () => {
    const parsed = CritiqueSchema.parse({
      score: 14, accept: true,
      issues: [{ severity: 'High', target: 'test', message: 'm' }, { severity: 'blocker', target: 't', message: 'm' }, { severity: 'nit', target: 't', message: 'm' }],
    });
    expect(parsed.score).toBe(10);
    expect(parsed.issues.map((i) => i.severity)).toEqual(['major', 'critical', 'minor']);
  });

  it('accepts numeric strings for scores and defaults missing issues', () => {
    expect(CritiqueSchema.parse({ score: '6.5', accept: false })).toEqual({ score: 6.5, accept: false, issues: [] });
  });

  it('rejects null or empty scores instead of counting them as zero', () => {
    expect(() => CritiqueSchema.parse({ score: null, accept: true })).toThrow();
    expect(() => CritiqueSchema.parse({ score: '', accept: true })).toThrow();
  });

  it('downgrades coverage-gap requests to minor so they never veto', () => {
    const parsed = CritiqueSchema.parse({ score: 5, accept: false, issues: [{ severity: 'critical', target: 'coverage-gap', message: 'add a keyboard journey' }] });
    expect(parsed.issues[0].severity).toBe('minor');
  });

  it('recognizes severities with punctuation or extra words', () => {
    const parsed = CritiqueSchema.parse({ score: 5, accept: false, issues: [{ severity: 'CRITICAL!', target: 't', message: 'm' }, { severity: ' minor ', target: 't', message: 'n' }] });
    expect(parsed.issues.map((i) => i.severity)).toEqual(['critical', 'minor']);
  });

  it('rejects a critique with no score', () => {
    expect(() => CritiqueSchema.parse({ accept: true })).toThrow();
  });
});

describe('aggregateVerdict', () => {
  it('accepts when the average meets the minimum and nothing is critical', () => {
    const v = aggregateVerdict([{ judge: 'a', critique: critique(8) }, { judge: 'b', critique: critique(6) }], policy);
    expect(v.accepted).toBe(true);
    expect(v.averageScore).toBe(7);
    expect(v.vetoed).toBe(false);
  });

  it('rejects when the average is below the minimum', () => {
    expect(aggregateVerdict([{ judge: 'a', critique: critique(6.9) }], policy).accepted).toBe(false);
  });

  it('vetoes on a critical issue from a rejecting judge even with a high average', () => {
    const v = aggregateVerdict([
      { judge: 'a', critique: critique(10) },
      { judge: 'b', critique: critique(9, [{ severity: 'critical', target: 'test', message: 'deletes real data' }], false) },
    ], policy);
    expect(v.vetoed).toBe(true);
    expect(v.accepted).toBe(false);
  });

  it('ignores a critical issue from a judge who still voted to accept', () => {
    const v = aggregateVerdict([
      { judge: 'a', critique: critique(9, [{ severity: 'critical', target: 't', message: 'out of my area' }], true) },
      { judge: 'b', critique: critique(9) },
    ], policy);
    expect(v.vetoed).toBe(false);
    expect(v.accepted).toBe(true);
  });

  it('does not veto when vetoOnCritical is off', () => {
    const v = aggregateVerdict([{ judge: 'a', critique: critique(9, [{ severity: 'critical', target: 't', message: 'm' }], false) }], { ...policy, vetoOnCritical: false });
    expect(v.accepted).toBe(true);
  });

  it('merges issues across judges, tags the judge, orders by severity and drops duplicates', () => {
    const v = aggregateVerdict([
      { judge: 'a', critique: critique(5, [{ severity: 'minor', target: 't', message: 'Use getByRole' }, { severity: 'major', target: 't', message: 'No assertion' }]) },
      { judge: 'b', critique: critique(5, [{ severity: 'critical', target: 't', message: 'Hardcoded password' }, { severity: 'major', target: 't', message: 'no assertion' }]) },
    ], policy);
    expect(v.issues.map((i) => [i.severity, i.judge, i.message])).toEqual([
      ['critical', 'b', 'Hardcoded password'],
      ['major', 'a', 'No assertion'],
      ['minor', 'a', 'Use getByRole'],
    ]);
  });

  it('keeps the more severe copy when judges report the same issue at different severities', () => {
    const v = aggregateVerdict([
      { judge: 'a', critique: critique(5, [{ severity: 'minor', target: 't', message: 'No assertion.' }]) },
      { judge: 'b', critique: critique(5, [{ severity: 'critical', target: 't', message: 'no assertion' }]) },
    ], policy);
    expect(v.issues).toHaveLength(1);
    expect(v.issues[0].severity).toBe('critical');
  });

  it('caps the merged issue list', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ severity: 'minor' as const, target: 't', message: `issue ${i}` }));
    expect(aggregateVerdict([{ judge: 'a', critique: critique(5, many) }], policy).issues).toHaveLength(10);
  });

  it('counts accept votes', () => {
    const v = aggregateVerdict([{ judge: 'a', critique: critique(8) }, { judge: 'b', critique: critique(8, [], false) }], policy);
    expect(v.acceptVotes).toBe(1);
    expect(v.critiques).toHaveLength(2);
  });
});

describe('resolveJudges', () => {
  it('maps built-in ids to profiles and passes custom profiles through', () => {
    const custom = { id: 'perf', title: 'Performance engineer', focus: 'slow pages' };
    const judges = resolveJudges(['qa-lead', 'accessibility', custom]);
    expect(judges.map((j) => j.id)).toEqual(['qa-lead', 'accessibility', 'perf']);
    expect(judges[0]).toBe(BUILT_IN_JUDGES['qa-lead']);
  });

  it('limits the security judge to artifacts with input, and UX to plans and flow tests', () => {
    const pageTest = { kind: 'test' as const, code: '', context: '', origin: 'page' as const, hasInput: false };
    const formFlowTest = { kind: 'test' as const, code: '', context: '', origin: 'flow' as const, hasInput: true };
    const plan = { kind: 'app-model' as const, appModel: { productSummary: '', personas: [], journeys: [] }, context: '' };
    const applies = (id: 'security' | 'ux' | 'qa-lead', a: Parameters<NonNullable<JudgeProfile['appliesTo']>>[0]) => BUILT_IN_JUDGES[id].appliesTo?.(a) ?? true;
    expect(applies('security', pageTest)).toBe(false);
    expect(applies('security', formFlowTest)).toBe(true);
    expect(applies('security', plan)).toBe(true);
    expect(applies('ux', pageTest)).toBe(false);
    expect(applies('ux', formFlowTest)).toBe(true);
    expect(applies('qa-lead', pageTest)).toBe(true);
  });

  it('provides the four built-in experts', () => {
    expect(Object.keys(BUILT_IN_JUDGES).sort()).toEqual(['accessibility', 'qa-lead', 'security', 'ux']);
  });
});

describe('Jury', () => {
  const artifact = { kind: 'test' as const, code: "test('x', async () => {});", context: 'Flow: sign up', origin: 'flow' as const, hasInput: true };

  it('asks every judge independently and aggregates their critiques', async () => {
    const client = new JudgeClient({
      'QA lead': JSON.stringify(critique(8)),
      'Security engineer': JSON.stringify(critique(4, [{ severity: 'major', target: 'test', message: 'no negative case' }])),
    });
    const verdict = await new Jury(client, [judgeA, judgeB], policy, { delay: async () => {} }).deliberate(artifact);

    expect(client.requests).toHaveLength(2);
    expect(client.requests.every((r) => r.prompt.includes("test('x', async () => {});"))).toBe(true);
    expect(verdict.averageScore).toBe(6);
    expect(verdict.accepted).toBe(false);
    expect(verdict.issues[0].judge).toBe('security');
  });

  it('asks judges deterministically (temperature 0)', async () => {
    const client = new JudgeClient({ 'QA lead': JSON.stringify(critique(8)), 'Security engineer': JSON.stringify(critique(8)) });
    await new Jury(client, [judgeA, judgeB], policy, { delay: async () => {} }).deliberate(artifact);
    expect(client.requests.every((r) => r.temperature === 0)).toBe(true);
  });

  it('sends app-model screenshots to every judge', async () => {
    const client = new JudgeClient({ 'QA lead': JSON.stringify(critique(8)) });
    const shot = Buffer.from('png');
    await new Jury(client, [judgeA], policy, { delay: async () => {} }).deliberate({
      kind: 'app-model', appModel: { productSummary: 'x', personas: [], journeys: [] }, context: 'ctx', images: [shot],
    });
    expect(client.requests[0].images).toEqual([shot]);
  });

  it('only asks judges whose expertise applies to the artifact', async () => {
    const client = new JudgeClient({ 'QA lead': JSON.stringify(critique(8)), 'Security engineer': JSON.stringify(critique(2)) });
    const security = { ...judgeB, appliesTo: (a: { kind: string }) => a.kind === 'app-model' };
    const verdict = await new Jury(client, [judgeA, security], policy, { delay: async () => {} }).deliberate(artifact);
    expect(client.requests).toHaveLength(1);
    expect(verdict.averageScore).toBe(8);
  });

  it('falls back to every judge when none applies', async () => {
    const client = new JudgeClient({ 'Security engineer': JSON.stringify(critique(6)) });
    const security = { ...judgeB, appliesTo: () => false };
    const verdict = await new Jury(client, [security], policy, { delay: async () => {} }).deliberate(artifact);
    expect(verdict.critiques).toHaveLength(1);
  });

  it('requires at least half of the asked judges to respond', async () => {
    const judgeC = { id: 'ux', title: 'UX researcher', focus: 'users' };
    const client = new JudgeClient({ 'QA lead': JSON.stringify(critique(9)) });
    await expect(new Jury(client, [judgeA, judgeB, judgeC], policy, { delay: async () => {}, maxAttempts: 1 }).deliberate(artifact))
      .rejects.toThrow(/only 1 of 3 judges/i);
  });

  it('ignores a judge that fails and records it', async () => {
    const client = new JudgeClient({ 'QA lead': JSON.stringify(critique(9)), 'Security engineer': new Error('down') });
    const verdict = await new Jury(client, [judgeA, judgeB], policy, { delay: async () => {}, maxAttempts: 1 }).deliberate(artifact);
    expect(verdict.accepted).toBe(true);
    expect(verdict.failedJudges).toEqual(['security']);
  });

  it('throws when every judge fails', async () => {
    const client = new JudgeClient({});
    await expect(new Jury(client, [judgeA, judgeB], policy, { delay: async () => {}, maxAttempts: 1 }).deliberate(artifact))
      .rejects.toThrow(/all 2 judges failed/i);
  });

  it('requires at least one judge', () => {
    expect(() => new Jury(new JudgeClient({}), [], policy)).toThrow(/at least one judge/i);
  });
});

describe('deliberateAndRevise', () => {
  const verdictOf = (accepted: boolean, score: number): Verdict => ({
    accepted, averageScore: score, vetoed: false, acceptVotes: accepted ? 1 : 0, issues: [], critiques: [], failedJudges: [],
  });

  it('returns the original without revising when the first verdict accepts', async () => {
    let revisions = 0;
    const result = await deliberateAndRevise('v1', {
      review: async () => verdictOf(true, 9),
      revise: async () => { revisions++; return 'v2'; },
      maxRevisions: 2,
    });
    expect(result).toMatchObject({ value: 'v1', revisions: 0 });
    expect(result.verdict.accepted).toBe(true);
    expect(revisions).toBe(0);
  });

  it('revises with the verdict until accepted', async () => {
    const seen: string[] = [];
    const result = await deliberateAndRevise('v1', {
      review: async (v) => { seen.push(v); return verdictOf(v === 'v3', v === 'v3' ? 8 : 4); },
      revise: async (v) => (v === 'v1' ? 'v2' : 'v3'),
      maxRevisions: 3,
    });
    expect(result).toMatchObject({ value: 'v3', revisions: 2 });
    expect(seen).toEqual(['v1', 'v2', 'v3']);
  });

  it('stops after maxRevisions and keeps the best-scoring version', async () => {
    const scores: Record<string, number> = { v1: 5, v2: 6, v3: 3 };
    const result = await deliberateAndRevise('v1', {
      review: async (v) => verdictOf(false, scores[v]),
      revise: async (v) => (v === 'v1' ? 'v2' : 'v3'),
      maxRevisions: 2,
    });
    expect(result.value).toBe('v2');
    expect(result.verdict.averageScore).toBe(6);
    expect(result.revisions).toBe(2);
  });

  it('prefers an accepted version over a higher-scoring rejected one', async () => {
    const vetoed: Verdict = { ...verdictOf(false, 9), vetoed: true };
    const result = await deliberateAndRevise('v1', {
      review: async (v) => (v === 'v1' ? vetoed : verdictOf(true, 7.5)),
      revise: async () => 'v2',
      maxRevisions: 1,
    });
    expect(result.value).toBe('v2');
  });

  it('returns the best version so far when a review fails after a revision', async () => {
    let round = 0;
    const result = await deliberateAndRevise('v1', {
      review: async () => { if (round++ > 0) throw new Error('judges offline'); return verdictOf(false, 5); },
      revise: async () => 'v2',
      maxRevisions: 2,
    });
    expect(result.value).toBe('v1');
    expect(result.reviewError).toBe('judges offline');
  });

  it('prefers the newer revision when scores tie', async () => {
    const result = await deliberateAndRevise('v1', {
      review: async () => verdictOf(false, 5),
      revise: async () => 'v2',
      maxRevisions: 1,
    });
    expect(result.value).toBe('v2');
  });

  it('does not revise when maxRevisions is 0', async () => {
    const result = await deliberateAndRevise('v1', {
      review: async () => verdictOf(false, 2),
      revise: async () => { throw new Error('should not revise'); },
      maxRevisions: 0,
    });
    expect(result.value).toBe('v1');
  });

  it('keeps the best version so far when a revision fails', async () => {
    const result = await deliberateAndRevise('v1', {
      review: async () => verdictOf(false, 5),
      revise: async () => { throw new Error('model down'); },
      maxRevisions: 2,
    });
    expect(result.value).toBe('v1');
    expect(result.revisionError).toBe('model down');
  });
});
