import type { FlowStep } from '../provider.js';
import { truncate } from '../../util/text.js';

const MAX_SNAPSHOT_CHARS = 12_000;

function describeStep(step: FlowStep, i: number): string {
  const target = step.selector ? ` on ${step.selector}` : '';
  const value = step.value ? ` with value "${step.value}"` : '';
  return [
    `Step ${i + 1}: ${step.action}${target}${value} (at ${step.url})`,
    step.error ? `  FAILED: ${step.error}` : '',
    step.observed ? `  Observed: ${step.observed}` : '',
  ].filter(Boolean).join('\n');
}

export function buildFlowDiscoveryPrompt(ariaSnapshot: string, history: FlowStep[], objective: string): string {
  const historyText = history.length > 0 ? history.map(describeStep).join('\n') : 'No actions taken yet.';

  return `You are an AI test explorer driving a real browser through one user journey. The screenshot shows the current page.

**Current accessibility tree:**
\`\`\`
${truncate(ariaSnapshot, MAX_SNAPSHOT_CHARS)}
\`\`\`

**Actions so far:**
${historyText}

**Objective:**
${objective}

**Rules:**
- Pursue ONLY the objective above. Do not explore unrelated features.
- Use Playwright locator syntax for selectors: getByRole > getByLabel > getByText > getByTestId.
- If a step FAILED, try a different locator or approach instead of repeating it.
- For negative and edge journeys: enter the invalid or unusual input exactly as the objective describes and do not correct it. After you have submitted the form or left the field, set flowComplete=true with outcome "rejected_as_expected" as soon as the app shows an error or validation message caused by your input, disables the action, or refuses to proceed. Messages that were already on the page before your input do not count.
- For happy journeys: set flowComplete=true with outcome "achieved" once the expected result is visible.
- If you cannot proceed (missing control, login wall, broken page), set flowComplete=true with outcome "blocked". If the app did something clearly wrong, use outcome "unexpected".
- While still working, use outcome "in_progress".
- For form data use realistic values; emails must use example.com with a unique suffix (e.g. qa+${Date.now()}@example.com) so reruns do not collide.

Respond with ONLY a JSON object:
{
  "action": "click|fill|select|hover|press|navigate|done",
  "selector": "page.getByRole(...) — required for click, fill, select, hover, press",
  "value": "text for fill/select, key for press, URL for navigate",
  "reasoning": "Why this action moves the objective forward",
  "expectation": "What should visibly happen after this action",
  "flowComplete": false,
  "outcome": "in_progress|achieved|rejected_as_expected|blocked|unexpected",
  "observedEvidence": "When complete: the visible text or state that proves the outcome"
}`;
}
