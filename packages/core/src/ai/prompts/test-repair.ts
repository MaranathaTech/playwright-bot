export interface RepairPromptInput {
  code: string;
  error: string;
  context: string;
  failurePage?: string;
  previousError?: string;
}

export function buildTestRepairPrompt({ code, error, context, failurePage, previousError }: RepairPromptInput): string {
  return `This generated Playwright test failed when run against the real application. Diagnose the failure, then fix the test only if the test is what is wrong.${failurePage ? ' The screenshot shows the page at the moment of failure.' : ''}

## Failing test
\`\`\`ts
${code}
\`\`\`

## Failure
\`\`\`
${error}
\`\`\`
${failurePage ? `\n## Page at failure (accessibility snapshot)\n${failurePage}\n` : ''}${previousError ? `\n## Previous repair attempt also failed\n${previousError}\n` : ''}
## What was observed during exploration
${context}

## Diagnosis (choose one)
- "test_wrong": the app behaves as observed during exploration, but the test uses a wrong locator, wrong wait, wrong step order, or wrong expected text. Fix the test.
- "app_wrong": the app did not do what it did during exploration or what the journey requires (e.g. no validation error, a crash, a missing page). Do NOT change the test to match; the failure is a finding.
- "flaky": the failure looks timing-related and the test is otherwise correct. Return the test unchanged.
- "env": the environment is broken (server down, auth expired, browser missing). Return the test unchanged.

## Rules for test_wrong fixes
- Use only locators and text visible on the page at failure or in the observed context. Never invent message text.
- Do not delete assertions, replace content checks with presence checks, or mark tests test.fixme. A fix that weakens assertions is rejected automatically.
- Keep \`import { test, expect } from '@playwright/test';\`.

Respond with ONLY a JSON object:
{ "diagnosis": "test_wrong|app_wrong|flaky|env", "evidence": "what on the page or in the error supports the diagnosis", "code": "the complete test file" }`;
}
