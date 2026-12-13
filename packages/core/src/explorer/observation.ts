import { compareAriaSnapshots } from '../check/aria-diff.js';

interface PageState {
  url: string;
  ariaSnapshot: string;
}

const MAX_LINES = 5;
const MAX_LINE_LENGTH = 120;
const SALIENT = /alert|status|dialog|error|invalid|required|success|welcome|heading/i;

/** One-line description of what an action visibly changed, fed back to the model as history. */
export function summarizeChange(before: PageState, after: PageState): string {
  const parts: string[] = [];
  if (before.url !== after.url) parts.push(`URL changed to ${after.url}`);

  const { added, removed } = compareAriaSnapshots(before.ariaSnapshot, after.ariaSnapshot);
  const lines = [...added.filter((l) => SALIENT.test(l)), ...added.filter((l) => !SALIENT.test(l))]
    .slice(0, MAX_LINES)
    .map((l) => l.replace(/^-\s*/, '').slice(0, MAX_LINE_LENGTH));
  if (lines.length > 0) parts.push(`New on page: ${lines.join(' | ')}`);
  else if (removed.length > 0) parts.push(`${removed.length} element(s) removed`);

  return parts.length > 0 ? parts.join('; ') : 'No visible change';
}
