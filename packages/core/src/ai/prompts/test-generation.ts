import type { FlowStep, PageAnalysis, UserFlow } from '../provider.js';
import { truncate } from '../../util/text.js';

function isPageAnalysis(input: PageAnalysis | UserFlow): input is PageAnalysis {
  return 'elementAnalysis' in input;
}

export function buildTestGenerationPrompt(analysis: PageAnalysis | UserFlow): string {
  if (isPageAnalysis(analysis)) {
    return buildPageTestPrompt(analysis);
  }
  return buildFlowTestPrompt(analysis);
}

function buildPageTestPrompt(analysis: PageAnalysis): string {
  const { url, title, elementAnalysis } = analysis;

  return `Generate a Playwright test file (.spec.ts) for the following page analysis.

**Page URL:** ${url}
**Page Title:** ${title}

**Page Description:** ${elementAnalysis.pageDescription}

**Interactive Elements:**
${JSON.stringify(elementAnalysis.elements)}

**Suggested Test Scenarios:**
${JSON.stringify(elementAnalysis.testScenarios)}

**Form Flows:**
${JSON.stringify(elementAnalysis.formFlows)}

**Observed page (accessibility tree):**
\`\`\`
${truncate(analysis.ariaSnapshot, MAX_FINAL_SNAPSHOT_CHARS)}
\`\`\`

**Requirements:**
1. Use \`import { test, expect } from '@playwright/test';\`
2. Use \`test.describe\` to group related tests
3. Each test should navigate to the page URL first
4. Use the locators exactly as provided (getByRole, getByLabel, getByText, getByTestId)
5. Assert only on text, roles and URLs that appear in the observed page above; never invent message text
5a. These scenarios were not executed: write negative or edge scenarios whose outcome is not visible above as test.fixme with a comment describing the expected behavior
6. Use \`test.beforeEach\` for common setup (navigation)
7. Generate realistic test data for form fills; values that must be unique (emails, usernames) are built at runtime, e.g. \`qa+\${Date.now()}@example.com\`
8. Add meaningful test names that describe the user behavior being tested
9. Handle async operations with appropriate waits

Generate ONLY the TypeScript code, no explanations. The code should be complete and runnable.`;
}

const MAX_FINAL_SNAPSHOT_CHARS = 6_000;

const KIND_GUIDANCE = {
  happy: 'This is a happy path: assert the successful end state described in the expected outcome.',
  edge: 'This is an edge case: assert one concrete, observable check of how the app handled it, such as an item count, an empty-state message, or a disabled control.',
  negative: 'This is a negative case: assert the error, validation message, or rejection the app shows. Do NOT assert success.',
} as const;

function buildPersonaContext(flow: UserFlow): string {
  if (!flow.persona || !flow.journey) return '';
  const { persona, journey } = flow;
  return `
**Persona:** ${persona.name} — ${persona.description} (access: ${persona.accessLevel})
**Journey:** ${journey.name} (${journey.kind} path, ${journey.priority} priority)
**Objective:** ${journey.objective}
**Expected Outcome:** ${journey.expectedOutcome}
**Guidance:** ${KIND_GUIDANCE[journey.kind]}
`;
}

function describeStep(step: FlowStep, i: number): string {
  return [
    `Step ${i + 1}: ${step.action}${step.selector ? ` → "${step.selector}"` : ''}${step.value ? ` (value: "${step.value}")` : ''}`,
    `  Reasoning: ${step.reasoning}`,
    step.expectation ? `  Expected after step: ${step.expectation}` : '',
    step.error ? `  FAILED during exploration: ${step.error}` : '',
    step.observed ? `  Observed after step: ${step.observed}` : '',
    step.verification ? `  Independently verified after step: ${step.verification.met ? 'yes' : 'no'} (${step.verification.reason})` : '',
    `  URL: ${step.url}`,
  ].filter(Boolean).join('\n');
}

function describeVerification(flow: UserFlow): string {
  const v = flow.outcomeVerification;
  if (!v) return '';
  const verdict = flow.verified === false ? 'DISPUTED' : flow.verified ? 'confirmed' : 'inconclusive';
  const observed = v.observedText ? `\n**Text actually shown (use this for assertions):** ${v.observedText}` : '';
  return `\n**Independent verification of the outcome:** ${verdict} (met: ${v.met ? 'yes' : 'no'}, confidence ${v.confidence.toFixed(2)}) — ${v.reason}${observed}`;
}

function buildObservedOutcome(flow: UserFlow): string {
  if (!flow.outcome && !flow.finalAriaSnapshot && !flow.suspectedDefect) return '';
  return `
**Observed Outcome:** ${flow.outcome ?? 'unknown'}${flow.evidence ? ` — ${flow.evidence}` : ''}${describeVerification(flow)}${flow.suspectedDefect ? `\n**Suspected app defect:** ${flow.suspectedDefect}` : ''}
**Observed final page (accessibility tree):**
\`\`\`
${truncate(flow.finalAriaSnapshot ?? '', MAX_FINAL_SNAPSHOT_CHARS)}
\`\`\`
`;
}

function buildFlowTestPrompt(flow: UserFlow): string {
  return `Generate a Playwright test file (.spec.ts) for the following user flow, which was executed in a real browser.

**Flow Name:** ${flow.name}
**Start URL:** ${flow.startUrl}
**End URL:** ${flow.endUrl}
${buildPersonaContext(flow)}
**Steps:**
${flow.steps.map(describeStep).join('\n')}
${buildObservedOutcome(flow)}
**Requirements:**
1. Use \`import { test, expect } from '@playwright/test';\`
2. Translate the steps into a single test (or a small suite if sub-flows are identifiable); skip steps that FAILED during exploration
3. Navigate to the start URL first
4. Use the locators from the steps exactly (they are already in Playwright format)
5. Assert only on text, roles and URLs that appear in the observed final page, the observed changes, or the evidence. Never invent message text. If the expected outcome is not visible there, mark the test with \`test.fixme\` and a comment explaining what was expected
5a. If a suspected app defect is listed, write the test as it should behave but mark it test.fixme with a comment describing the defect
5b. If the independent verifier disputed the outcome, write the test as test.fixme with a comment quoting the verifier's reason; do not assert the claimed outcome
6. Use web-first assertions (\`await expect(locator).toBeVisible()\`, \`toHaveText\`, \`toHaveURL\`) instead of fixed waits
7. Values that must be unique (emails, usernames) are built at runtime, e.g. \`qa+\${Date.now()}@example.com\`; never hardcode them
8. Name the test after the flow objective; when a persona is given, wrap the test in \`test.describe('<persona name>', ...)\`

Generate ONLY the TypeScript code, no explanations. The code should be complete and runnable.`;
}
