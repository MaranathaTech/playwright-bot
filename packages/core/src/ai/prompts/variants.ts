import type { Journey, UserFlow } from '../provider.js';

export function buildVariantPrompt(flow: UserFlow, max: number, existing: Pick<Journey, 'name' | 'objective'>[] = []): string {
  const steps = flow.steps
    .map((s, i) => `${i + 1}. ${s.action}${s.selector ? ` ${s.selector}` : ''}${s.value ? ` = "${s.value}"` : ''}${s.error ? ' (FAILED, did not happen)' : s.observed ? ` → ${s.observed}` : ''}`)
    .join('\n') || 'none';
  const planned = existing.map((j) => `- ${j.name}: ${j.objective}`).join('\n') || '- none';

  return `A user journey just succeeded in a real browser. Derive variants of it that test how the app handles bad or unusual use.

**Persona:** ${flow.persona?.name ?? 'unknown'} — ${flow.persona?.description ?? ''}
**Journey:** ${flow.journey?.name ?? flow.name} (starts at ${flow.startUrl})
**Recorded steps:**
${steps}

**Journeys already planned (do not repeat these):**
${planned}

## Instructions
- Propose up to ${max} variants. Each must change exactly one thing about the recorded steps: an invalid value, an empty required field, a boundary or very long value, or skipping a step.
- kind is "negative" when the app should reject the change and "edge" when it should handle a valid but unusual case.
- Reuse the recorded controls; name them by their exact labels. Never plan irreversible actions.
- expectedOutcome must be an assertable fact (visible text, URL pattern, or control state).

Respond with ONLY a JSON object:
{
  "journeys": [
    {
      "name": "Short variant name",
      "personaId": "${flow.persona?.id ?? ''}",
      "kind": "negative|edge",
      "priority": "high|medium|low",
      "startUrl": "${flow.startUrl}",
      "objective": "What to do differently, including the exact input",
      "steps": ["Step naming the exact control label"],
      "expectedOutcome": "Assertable observable result",
      "change": "The single change from the recorded steps (e.g. leave Email empty)"
    }
  ]
}`;
}
