/** Adds the @playwright/test import if missing and drops duplicate import lines. */
export function ensurePlaywrightImport(code: string): string {
  const withImport = code.includes("from '@playwright/test'") || code.includes('from "@playwright/test"')
    ? code
    : `import { test, expect } from '@playwright/test';\n\n${code}`;
  const seen = new Set<string>();
  return withImport
    .split('\n')
    .filter((line) => {
      if (!line.startsWith('import ')) return true;
      if (seen.has(line)) return false;
      seen.add(line);
      return true;
    })
    .join('\n');
}

/** Turns every `test(` call into `test.fixme(` so a known-bad test is reported but cannot fail the run. */
export function markFixme(code: string): string {
  return code.replace(/^(\s*)test\(/gm, '$1test.fixme(');
}

/** Prefixes every line with `// `, splitting on all JS line terminators so text can never escape the comment. */
export function toCommentLines(text: string): string[] {
  return text.split(/\r\n|[\r\n\u2028\u2029]/).map((line) => `// ${line}`);
}

const CONTENT_MATCHERS = /\.(toHaveText|toContainText|toHaveURL|toHaveValue|toHaveValues|toHaveCount|toHaveAttribute|toHaveTitle|toBeDisabled|toBeEnabled|toBeChecked|toBeEmpty|toHaveClass)\s*\(/g;

function strength(code: string): { expects: number; content: number; live: number } {
  return {
    expects: (code.match(/\bexpect(\.soft)?\s*\(/g) ?? []).length,
    content: (code.match(CONTENT_MATCHERS) ?? []).length,
    live: (code.match(/^\s*test\(/gm) ?? []).length,
  };
}

/** True when a rewrite has fewer assertions, fewer content checks, or fewer live tests than before. */
export function weakensAssertions(before: string, after: string): boolean {
  const a = strength(before);
  const b = strength(after);
  return b.expects < a.expects || b.content < a.content || b.live < a.live;
}

/** Comments out a whole file, e.g. one that cannot even be loaded and would abort the user's suite. */
export function commentOut(code: string): string {
  return toCommentLines(code).join('\n');
}
