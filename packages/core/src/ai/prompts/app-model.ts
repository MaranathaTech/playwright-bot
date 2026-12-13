import type { AppModelBudget, PageSummary } from '../provider.js';

/** Page summaries as shown to both the planner and the judges who review its plan. */
export function renderPageSummaries(pages: PageSummary[]): string {
  return pages.map((p, i) =>
    `### Page ${i + 1}: ${p.title} (${p.url})
${p.pageDescription}
Elements:
${p.elements.map((e) => `- ${e}`).join('\n') || '- none'}
Forms:
${p.forms.map((f) => `- ${f}`).join('\n') || '- none'}
Suggested scenarios:
${p.scenarios.map((s) => `- ${s}`).join('\n') || '- none'}`,
  ).join('\n\n');
}

export function buildAppModelPrompt(pages: PageSummary[], budget: AppModelBudget): string {
  const pagesText = renderPageSummaries(pages);

  const accessRule = budget.hasAuth
    ? 'Sign-in is configured, so personas may be "authenticated" or "admin" when the UI supports it.'
    : 'Sign-in is NOT available for this run. Only plan "anonymous" personas; journeys must not require logging in (sign-up and failed login attempts are fine).';

  return `You are a senior QA strategist. The screenshots show representative pages of a web application, and below is a summary of every page an automated crawler visited, with the Playwright locator of each control. Build a model of the application for test planning.

## Crawled pages

${pagesText}

## Instructions
1. Summarize what the product is and who it serves.
2. Infer up to ${budget.maxPersonas} distinct personas: real kinds of users with different goals or access levels. Only include personas the UI actually supports. ${accessRule}
3. For each persona, plan up to ${budget.maxJourneysPerPersona} user journeys, mixing three kinds:
   - "happy": the main success path for one of the persona's goals
   - "edge": unusual but valid usage (boundary values, empty results, very long input, last page of a list, back navigation mid-flow)
   - "negative": invalid usage the app should reject gracefully (bad formats, missing required fields, wrong credentials, forbidden actions)
4. Each journey must start on one of the crawled URLs. Its steps must name the exact visible labels of the controls involved, and its objective must include any concrete input to use (e.g. the invalid email to type).
5. Plan at least one negative journey for every form. Never plan irreversible actions (deleting data or accounts, real payments, sending messages to real people).
6. Write expectedOutcome as an assertable fact: visible text, a URL pattern, or a control state (e.g. "status text contains 'Invalid email'", "URL contains /dashboard", "Submit button is disabled"). If you cannot know the exact text, describe what kind of message appears rather than inventing wording.

Respond with ONLY a JSON object:
{
  "productSummary": "What the app is and who it is for",
  "personas": [
    {
      "id": "kebab-case-slug",
      "name": "Human-readable name",
      "description": "Who they are and what they care about",
      "goals": ["Goal 1"],
      "accessLevel": "anonymous|authenticated|admin"
    }
  ],
  "journeys": [
    {
      "name": "Short journey name",
      "personaId": "persona id",
      "kind": "happy|edge|negative",
      "priority": "high|medium|low",
      "startUrl": "One of the crawled URLs",
      "objective": "What the persona tries to do, including any specific input to use",
      "steps": ["Step naming the exact control label"],
      "expectedOutcome": "Assertable observable result"
    }
  ]
}`;
}
