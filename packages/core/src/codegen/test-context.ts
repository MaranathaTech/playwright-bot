import type { PageAnalysis, UserFlow } from '../ai/provider.js';
import { truncate } from '../util/text.js';

// Same cap the test generator uses, so judges and repairers see the evidence the generator saw.
const MAX_CONTEXT_SNAPSHOT_CHARS = 6_000;

export function enteredInput(source: PageAnalysis | UserFlow): boolean {
  if ('elementAnalysis' in source) {
    const { formFlows, elements } = source.elementAnalysis;
    return formFlows.length > 0 || elements.some((e) => ['input', 'textarea', 'select', 'checkbox', 'radio'].includes(e.type));
  }
  return source.steps.some((s) => s.action === 'fill' || s.action === 'select');
}

/** What a judge needs to know about where a test came from. */
export function describeTestContext(source: PageAnalysis | UserFlow): string {
  if ('elementAnalysis' in source) {
    const { url, title, elementAnalysis, ariaSnapshot } = source;
    return [
      `Page test for ${title} (${url}): ${elementAnalysis.pageDescription}`,
      `Elements: ${elementAnalysis.elements.map((e) => `${e.type} "${e.label}" → ${e.locator}`).join('; ') || 'none'}`,
      `Observed page (accessibility tree):\n${truncate(ariaSnapshot, MAX_CONTEXT_SNAPSHOT_CHARS)}`,
    ].join('\n');
  }
  const lines = [`Flow test: ${source.name} (starts at ${source.startUrl})`];
  if (source.persona && source.journey) {
    lines.push(
      `Persona: ${source.persona.name} (${source.persona.accessLevel}) — ${source.persona.description}`,
      `Journey: ${source.journey.kind} path — ${source.journey.objective}. Expected: ${source.journey.expectedOutcome}`,
    );
  }
  lines.push(
    `Recorded steps:\n${source.steps.map((s, i) => `${i + 1}. ${s.action}${s.selector ? ` ${s.selector}` : ''}${s.value ? ` = "${s.value}"` : ''}${s.error ? ` (FAILED: ${s.error})` : ''}${s.observed ? ` → ${s.observed}` : ''}`).join('\n') || 'none'}`,
    `Observed outcome: ${source.outcome ?? 'unknown'}${source.evidence ? ` — ${source.evidence}` : ''}`,
    source.outcomeVerification
      ? `Independent verification: ${source.verified === false ? 'DISPUTED' : source.verified ? 'confirmed' : 'inconclusive'} — ${source.outcomeVerification.reason}`
      : 'Independent verification: not run',
    `Observed final page (accessibility tree):\n${truncate(source.finalAriaSnapshot ?? '', MAX_CONTEXT_SNAPSHOT_CHARS)}`,
  );
  return lines.join('\n');
}

