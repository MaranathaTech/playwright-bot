import type {
  AppModel,
  Journey,
  PageAnalysis,
  PageSummary,
  Persona,
  ScenarioKind,
  UserFlow,
} from '../ai/provider.js';
import { slugify } from '../util/text.js';

export interface JourneyPlanOptions {
  maxPersonas: number;
  maxJourneysPerPersona: number;
  kinds: ScenarioKind[];
  hasAuth: boolean;
  baseUrl: string;
  /** Crawl include/exclude rules; journeys starting on disallowed URLs are dropped */
  isAllowed?: (url: string) => boolean;
}

export interface PlannedJourney {
  persona: Persona;
  journey: Journey;
}

const KIND_ORDER: ScenarioKind[] = ['happy', 'edge', 'negative'];
const PRIORITY_RANK = { high: 0, medium: 1, low: 2 } as const;

export function planJourneys(model: AppModel, options: JourneyPlanOptions): PlannedJourney[] {
  const personas = model.personas
    .filter((p) => options.hasAuth || p.accessLevel === 'anonymous')
    .slice(0, options.maxPersonas);

  const isAllowed = options.isAllowed ?? (() => true);
  const journeys = model.journeys
    .map((j) => ({ ...j, startUrl: resolveStartUrl(j.startUrl, options.baseUrl) }))
    .filter((j) => isAllowed(j.startUrl));
  const owners = new Map(journeys.map((j) => [j, resolvePersona(j, model.personas)]));
  return personas.flatMap((persona) =>
    pickJourneysForPersona(journeys.filter((j) => owners.get(j) === persona), options)
      .map((journey) => ({ persona, journey })),
  );
}

function pickJourneysForPersona(journeys: Journey[], options: JourneyPlanOptions): Journey[] {
  const queues = KIND_ORDER
    .filter((kind) => options.kinds.includes(kind))
    .map((kind) =>
      journeys
        .filter((j) => j.kind === kind)
        .sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]),
    );

  // Round-robin across kinds so a small budget still covers edge and negative cases.
  const picked: Journey[] = [];
  while (picked.length < options.maxJourneysPerPersona && queues.some((q) => q.length > 0)) {
    for (const queue of queues) {
      const next = queue.shift();
      if (next && picked.length < options.maxJourneysPerPersona) picked.push(next);
    }
  }
  return picked;
}

/** A journey belongs to exactly one persona: an id match wins over a name match. */
function resolvePersona(journey: Journey, personas: Persona[]): Persona | undefined {
  const ref = slugify(journey.personaId);
  return personas.find((p) => p.id === ref) ?? personas.find((p) => slugify(p.name) === ref);
}

function resolveStartUrl(startUrl: string, baseUrl: string): string {
  try {
    const resolved = new URL(startUrl, baseUrl);
    return resolved.origin === new URL(baseUrl).origin ? resolved.toString() : baseUrl;
  } catch {
    return baseUrl;
  }
}

export function summarizePages(pages: PageAnalysis[], maxElementChars = 2500): PageSummary[] {
  return pages.map((p) => {
    const { pageDescription, elements, formFlows, testScenarios } = p.elementAnalysis;
    return {
      url: p.url,
      title: p.title,
      pageDescription,
      elements: takeWithinBudget(elements.map((e) => `${e.type} "${e.label}" → ${e.locator}`), maxElementChars),
      forms: formFlows.map((f) =>
        `${f.name}: ${f.fields.map((field) => `${field.label} (${field.type})`).join(', ')} → ${f.submitLocator}`),
      scenarios: testScenarios.map((s) => `[${s.kind}] ${s.name}`),
    };
  });
}

function takeWithinBudget(lines: string[], maxChars: number): string[] {
  const kept: string[] = [];
  let used = 0;
  for (const line of lines) {
    used += line.length + 1;
    if (used > maxChars) break;
    kept.push(line);
  }
  return kept;
}

export function selectRepresentativeScreenshots(pages: PageAnalysis[], max: number): Buffer[] {
  if (pages.length === 0 || max <= 0) return [];
  const [start, ...rest] = pages;
  const richest = [...rest].sort(
    (a, b) => b.elementAnalysis.elements.length - a.elementAnalysis.elements.length,
  );
  return [start, ...richest].slice(0, max).map((p) => p.screenshot);
}

const KIND_INSTRUCTIONS: Record<Journey['kind'], string> = {
  happy: 'Complete the journey successfully.',
  edge: 'Use valid but unusual input or navigation (boundary values, empty results, very long text, going back mid-flow); expect success or graceful handling, and stop once the outcome is visible.',
  negative: 'Enter the invalid input the objective describes and submit it; do not correct it. Stop once the app shows how it rejects it.',
};

export function buildJourneyObjective(persona: Persona, journey: Journey): string {
  return [
    `Act as "${persona.name}" (${persona.description}; access: ${persona.accessLevel}).`,
    `Journey (${journey.kind} path): ${journey.objective}`,
    journey.steps.length > 0 ? `Planned steps: ${journey.steps.join(' → ')}` : '',
    `Expected outcome: ${journey.expectedOutcome}`,
    KIND_INSTRUCTIONS[journey.kind],
  ].filter(Boolean).join('\n');
}

export function flowFilePath(flow: UserFlow): string {
  if (flow.persona && flow.journey) {
    return `flows/${flow.persona.id}/${flow.journey.kind}-${slugify(flow.journey.name) || 'journey'}.spec.ts`;
  }
  return `flows/${slugify(flow.name) || 'flow'}.spec.ts`;
}

export interface VariantOptions {
  maxVariants: number;
  kinds: ScenarioKind[];
  baseUrl: string;
  isAllowed: (url: string) => boolean;
  /** Journeys already planned or derived; variants repeating one by name or objective are dropped */
  existing?: Pick<Journey, 'name' | 'objective'>[];
}

const normalize = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Normalizes model-proposed variants of a successful flow: same persona, non-happy kinds only, one named
 * change, not a repeat of an existing journey, on-site and allowed, capped.
 */
export function acceptVariants(variants: Journey[], source: UserFlow, options: VariantOptions): Journey[] {
  if (!source.journey || !source.persona || options.maxVariants <= 0) return [];
  const { persona, journey } = source;
  const seen = new Set((options.existing ?? []).flatMap((j) => [normalize(j.name), normalize(j.objective)]));
  const origin = new URL(options.baseUrl).origin;

  return variants
    .filter((v) => v.kind !== 'happy' && options.kinds.includes(v.kind) && v.change?.trim())
    .filter((v) => {
      const keys = [normalize(v.name), normalize(v.objective)];
      if (keys.some((k) => k && seen.has(k))) return false;
      keys.forEach((k) => seen.add(k));
      return true;
    })
    .map((v) => ({ ...v, personaId: persona.id, derivedFrom: journey.name, startUrl: variantStartUrl(v.startUrl, source.startUrl, origin) }))
    .filter((v) => options.isAllowed(v.startUrl))
    .slice(0, options.maxVariants);
}

function variantStartUrl(startUrl: string, fallback: string, origin: string): string {
  if (!startUrl) return fallback;
  try {
    const resolved = new URL(startUrl, fallback);
    return resolved.origin === origin ? resolved.toString() : fallback;
  } catch {
    return fallback;
  }
}
