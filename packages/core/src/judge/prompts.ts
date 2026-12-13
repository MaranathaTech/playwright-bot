import type { JudgeProfile, JuryArtifact, Verdict } from './jury.js';
import { COVERAGE_GAP } from './jury.js';
import type { AppModel, AppModelBudget, PageSummary } from '../ai/provider.js';
import { buildAppModelPrompt } from '../ai/prompts/app-model.js';

const TEST_CHECKLIST = [
  'Grounded: every asserted text, role and URL appears in the observed page, observed changes, or evidence',
  'Locators: role/label-based and taken from the recorded steps',
  'Kind-correct: negative cases assert the rejection, happy paths assert the success state',
  'Stable: web-first assertions, no fixed waits, unique runtime test data',
  'Safe: no real credentials, secrets, or irreversible actions',
];

const APP_MODEL_CHECKLIST = [
  'Grounded: every journey step names a control from the element lists',
  'Coverage: each persona has a happy path, and forms have negative journeys',
  'Realistic: personas are distinct and supported by the UI',
  'Assertable: expected outcomes are observable facts',
  'Safe: no irreversible actions (deleting data, payments, messaging real people)',
];

function renderArtifact(artifact: JuryArtifact): string {
  if (artifact.kind === 'app-model') {
    return `## Context\n${artifact.context}\n\n## App model under review (personas and planned journeys)\n\`\`\`json\n${JSON.stringify(artifact.appModel)}\n\`\`\``;
  }
  return `## Context\n${artifact.context}\n\n## Generated Playwright test under review\n\`\`\`ts\n${artifact.code}\n\`\`\``;
}

export function buildJudgePrompt(judge: JudgeProfile, artifact: JuryArtifact): string {
  const isPlan = artifact.kind === 'app-model';
  const subject = isPlan ? 'test plan (personas and journeys)' : 'generated Playwright test';
  const checklist = (isPlan ? APP_MODEL_CHECKLIST : TEST_CHECKLIST).map((c) => `- ${c}`).join('\n');
  const planRules = isPlan
    ? '\n- Flag any journey step that names a control that is not in the element list.\n- For issues about a journey, set target to the exact journey name; for a persona, its id.'
    : '';

  return `You are a ${judge.title} on an independent review panel for an AI-generated ${subject}. Other experts review other aspects; judge strictly from your own expertise.

**Your focus:** ${judge.focus}

${renderArtifact(artifact)}

## Checklist (work through it before scoring)
${checklist}

## Rules
- Any assertion on text, a role, or a URL not present in the observed page, observed changes, or evidence is a critical defect.
- Do not ask for journeys, steps, or assertions that the recorded evidence cannot support. Put such wishes under target "${COVERAGE_GAP}" with severity "minor".
- severity: "critical" (wrong, unsafe, or certain to fail), "major" (significant gap), "minor" (polish). Only issues within your focus; an empty list is fine.${planRules}
- List issues first, then score 0-10 for your area (7 = good enough to ship). Set accept=true only if you would approve it as-is.

Respond with ONLY a JSON object, fields in this order:
{
  "issues": [{ "severity": "critical|major|minor", "target": "what it is about", "message": "the problem", "suggestion": "how to fix it" }],
  "score": 0,
  "accept": false
}`;
}

export function formatIssues(verdict: Verdict, options: { forRevision?: boolean } = {}): string {
  const issues = options.forRevision ? verdict.issues.filter((i) => i.target !== COVERAGE_GAP) : verdict.issues;
  return issues
    .map((i) => `- [${i.severity}] (${i.judge}${i.target ? `, ${i.target}` : ''}) ${i.message}${i.suggestion ? ` → ${i.suggestion}` : ''}`)
    .join('\n') || '- (no specific issues listed; raise the overall quality)';
}

export function buildAppModelRevisionPrompt(
  appModel: AppModel,
  verdict: Verdict,
  pages: PageSummary[],
  budget: AppModelBudget,
): string {
  return `${buildAppModelPrompt(pages, budget)}

## Revision request
An expert review panel scored your previous app model ${verdict.averageScore.toFixed(1)}/10 and did not accept it.

Previous app model:
\`\`\`json
${JSON.stringify(appModel)}
\`\`\`

Issues raised:
${formatIssues(verdict, { forRevision: true })}

Fix the personas and journeys named in the issue targets, and resolve issues targeting "overall". Copy every other persona and journey unchanged. Stay within the persona and journey budget.`;
}

export function buildTestRevisionPrompt(code: string, verdict: Verdict, context: string): string {
  return `Revise this generated Playwright test. An expert review panel scored it ${verdict.averageScore.toFixed(1)}/10 and did not accept it.

## Context
${context}

## Current test
\`\`\`ts
${code}
\`\`\`

## Issues raised
${formatIssues(verdict, { forRevision: true })}

## Rules
- Resolve every critical and major issue; keep what already works.
- Keep using the locators and observed text from the context; never invent message text. If an expected outcome was not observed, use test.fixme with a comment instead of a guessed assertion.
- Keep \`import { test, expect } from '@playwright/test';\`.

Generate ONLY the complete revised TypeScript code, no explanations.`;
}
