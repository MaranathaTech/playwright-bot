import { z } from 'zod';
import { slugify } from '../util/text.js';

// ---- Zod Schemas ----
// Model output is validated leniently: casing, synonyms and missing lists are normalized so one
// slip doesn't discard an otherwise useful response. Structural problems still fail and re-prompt.

export function lenientEnum<const T extends [string, ...string[]]>(values: T, synonyms: Record<string, T[number]> = {}) {
  return z.preprocess((input) => {
    if (typeof input !== 'string') return input;
    const key = input.trim().toLowerCase().replace(/[\s_]+/g, '-');
    return values.find((v) => v.toLowerCase().replace(/_/g, '-') === key) ?? synonyms[key] ?? key;
  }, z.enum(values));
}

export const ScenarioKindSchema = lenientEnum(['happy', 'edge', 'negative'], {
  'happy-path': 'happy', positive: 'happy', success: 'happy', 'golden-path': 'happy',
  'edge-case': 'edge', boundary: 'edge', 'corner-case': 'edge',
  'negative-case': 'negative', 'negative-path': 'negative', error: 'negative', invalid: 'negative', failure: 'negative', 'sad-path': 'negative',
}).catch('happy');

export const PrioritySchema = lenientEnum(['high', 'medium', 'low'], {
  critical: 'high', p0: 'high', p1: 'high', normal: 'medium', p2: 'medium', p3: 'low', minor: 'low',
}).catch('medium');

const AccessLevelSchema = lenientEnum(['anonymous', 'authenticated', 'admin'], {
  guest: 'anonymous', public: 'anonymous', visitor: 'anonymous', unauthenticated: 'anonymous', 'logged-out': 'anonymous',
  'logged-in': 'authenticated', member: 'authenticated', user: 'authenticated', registered: 'authenticated', customer: 'authenticated',
  administrator: 'admin', superuser: 'admin', owner: 'admin',
}).catch('authenticated');

export const InteractiveElementSchema = z.object({
  type: lenientEnum(['button', 'link', 'input', 'select', 'checkbox', 'radio', 'textarea', 'tab', 'menu', 'dialog', 'other']).catch('other'),
  label: z.string(),
  locator: z.string(),
  locatorStrategy: lenientEnum(['getByRole', 'getByLabel', 'getByText', 'getByTestId', 'locator']).catch('locator'),
  description: z.string().default(''),
  suggestedInteraction: z.string().optional(),
});

export const TestScenarioSchema = z.object({
  name: z.string(),
  description: z.string().default(''),
  steps: z.array(z.string()).default([]),
  priority: PrioritySchema,
  kind: ScenarioKindSchema.default('happy'),
});

export const PageElementAnalysisSchema = z.object({
  pageDescription: z.string(),
  elements: z.array(InteractiveElementSchema).default([]),
  testScenarios: z.array(TestScenarioSchema).default([]),
  formFlows: z.array(z.object({
    name: z.string(),
    fields: z.array(z.object({
      locator: z.string(),
      type: z.string(),
      label: z.string(),
      sampleValue: z.string().default(''),
    })),
    submitLocator: z.string(),
  })).default([]),
});

const ELEMENT_ACTIONS = ['click', 'fill', 'select', 'hover', 'press'];

export const ActionDecisionSchema = z.object({
  action: lenientEnum(['click', 'fill', 'select', 'hover', 'press', 'done', 'navigate'], {
    type: 'fill', input: 'fill', enter: 'fill', 'fill-in': 'fill',
    tap: 'click', check: 'click', uncheck: 'click', submit: 'click',
    goto: 'navigate', visit: 'navigate', open: 'navigate',
    finish: 'done', complete: 'done', stop: 'done', none: 'done',
    'select-option': 'select', choose: 'select', keypress: 'press', 'press-key': 'press',
  }),
  selector: z.string().optional(),
  value: z.string().optional(),
  reasoning: z.string(),
  expectation: z.string().default(''),
  flowComplete: z.boolean().default(false),
  outcome: lenientEnum(['in_progress', 'achieved', 'rejected_as_expected', 'blocked', 'unexpected'], {
    'in-progress': 'in_progress', ongoing: 'in_progress', continue: 'in_progress',
    success: 'achieved', succeeded: 'achieved', complete: 'achieved', completed: 'achieved', done: 'achieved',
    'rejected-as-expected': 'rejected_as_expected', rejected: 'rejected_as_expected', 'expected-error': 'rejected_as_expected',
    stuck: 'blocked', 'cannot-proceed': 'blocked',
    finished: 'achieved', 'finished-successfully': 'achieved',
  }).default('in_progress'),
  observedEvidence: z.string().default(''),
}).superRefine((d, ctx) => {
  if (ELEMENT_ACTIONS.includes(d.action) && !d.selector) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['selector'], message: `selector is required for ${d.action}` });
  }
  if (d.action === 'navigate' && !d.value && !d.selector) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['value'], message: 'navigate requires a URL in value' });
  }
});

export const PersonaSchema = z.object({
  id: z.string().optional(),
  name: z.string(),
  description: z.string().default(''),
  goals: z.array(z.string()).default([]),
  accessLevel: AccessLevelSchema,
}).transform((p) => ({ ...p, id: slugify(p.id ?? '') || slugify(p.name) || 'persona' }));

export const JourneySchema = z.object({
  name: z.string(),
  personaId: z.string(),
  kind: ScenarioKindSchema,
  priority: PrioritySchema,
  startUrl: z.string(),
  objective: z.string(),
  steps: z.array(z.string()).default([]),
  expectedOutcome: z.string(),
  /** Name of the successful journey this variant was derived from */
  derivedFrom: z.string().optional(),
  /** For variants: the single thing changed from the source journey */
  change: z.string().optional(),
});

export const AppModelSchema = z.object({
  productSummary: z.string(),
  personas: z.array(PersonaSchema).min(1),
  journeys: z.array(JourneySchema).default([]),
});

// ---- Types ----

export type InteractiveElement = z.infer<typeof InteractiveElementSchema>;
export type TestScenario = z.infer<typeof TestScenarioSchema>;
export type PageElementAnalysis = z.infer<typeof PageElementAnalysisSchema>;
export type ActionDecision = z.infer<typeof ActionDecisionSchema>;
export type ScenarioKind = z.infer<typeof ScenarioKindSchema>;
export type Persona = z.infer<typeof PersonaSchema>;
export type Journey = z.infer<typeof JourneySchema>;
export type AppModel = z.infer<typeof AppModelSchema>;

export interface AppModelBudget {
  maxPersonas: number;
  maxJourneysPerPersona: number;
  /** Whether sign-in is configured; without it only anonymous personas can be explored */
  hasAuth: boolean;
}

export interface PageSummary {
  url: string;
  title: string;
  pageDescription: string;
  /** `type "label" → locator` per interactive element */
  elements: string[];
  /** `name: field (type), … → submit locator` per form */
  forms: string[];
  scenarios: string[];
}

/** An independent check of whether an expectation is visibly met. */
export interface StepVerdict {
  met: boolean;
  /** 0-1 */
  confidence: number;
  reason: string;
  /** Whether quoted text in the claim appears verbatim on the page (checked deterministically when quotes exist) */
  exactTextMatches?: boolean;
  /** The relevant text actually visible, for assertions */
  observedText?: string;
}

export type FlowOutcome = 'achieved' | 'rejected_as_expected' | 'blocked' | 'unexpected' | 'incomplete' | 'stopped';

export interface FlowStep {
  action: string;
  selector?: string;
  value?: string;
  reasoning: string;
  expectation?: string;
  /** Set when the action could not be executed */
  error?: string;
  /** URL after the action ran */
  afterUrl?: string;
  /** What visibly changed after the action */
  observed?: string;
  /** Independent check of this step's expectation (when per-step verification is on) */
  verification?: StepVerdict;
  screenshot?: Buffer;
  ariaSnapshot?: string;
  url: string;
  timestamp: number;
}

export interface PageAnalysis {
  url: string;
  title: string;
  elementAnalysis: PageElementAnalysis;
  screenshot: Buffer;
  ariaSnapshot: string;
  timestamp: number;
}

export interface UserFlow {
  name: string;
  startUrl: string;
  steps: FlowStep[];
  endUrl: string;
  success: boolean;
  outcome?: FlowOutcome;
  /** The model's description of the visible proof of the outcome */
  evidence?: string;
  /** ARIA snapshot of the page when the flow ended */
  finalAriaSnapshot?: string;
  /** Independent check of the claimed outcome against the final page */
  outcomeVerification?: StepVerdict;
  /** true: verifier agreed; false: verifier confidently disputed the outcome; undefined: not verified */
  verified?: boolean;
  /** The outcome contradicts the journey kind (e.g. a negative journey the app accepted) */
  suspectedDefect?: string;
  persona?: Persona;
  journey?: Journey;
}

// ---- Provider Interface ----

export interface AIProvider {
  analyzePageElements(
    screenshot: Buffer,
    ariaSnapshot: string,
    url: string,
  ): Promise<PageElementAnalysis>;

  decideNextAction(
    screenshot: Buffer,
    ariaSnapshot: string,
    history: FlowStep[],
    objective: string,
  ): Promise<ActionDecision>;

  synthesizeAppModel(
    pages: PageSummary[],
    screenshots: Buffer[],
    budget: AppModelBudget,
  ): Promise<AppModel>;

  /** Proposes edge/negative variants of a successful journey by changing its recorded steps. */
  deriveVariants(flow: UserFlow, max: number, existing?: Pick<Journey, 'name' | 'objective'>[]): Promise<Journey[]>;
}
