import { describe, it, expect } from 'vitest';
import { ensurePlaywrightImport, markFixme, weakensAssertions, commentOut } from '../codegen/playwright-code.js';

describe('ensurePlaywrightImport', () => {
  it('adds the import when missing', () => {
    expect(ensurePlaywrightImport("test('a', async () => {});")).toBe("import { test, expect } from '@playwright/test';\n\ntest('a', async () => {});");
  });

  it('leaves code with the import alone (either quote style)', () => {
    const code = 'import { test } from "@playwright/test";\ntest("a", async () => {});';
    expect(ensurePlaywrightImport(code)).toBe(code);
  });

  it('removes duplicate import lines', () => {
    const line = "import { test, expect } from '@playwright/test';";
    expect(ensurePlaywrightImport(`${line}\n${line}\ntest('a', () => {});`)).toBe(`${line}\ntest('a', () => {});`);
  });
});

describe('markFixme', () => {
  it('turns top-level and nested test() calls into test.fixme()', () => {
    const code = "test.describe('S', () => {\n  test('a', async () => {});\n  test.beforeEach(async () => {});\n});\ntest('b', async () => {});";
    expect(markFixme(code)).toBe("test.describe('S', () => {\n  test.fixme('a', async () => {});\n  test.beforeEach(async () => {});\n});\ntest.fixme('b', async () => {});");
  });

  it('does not touch test.describe, hooks, already-fixme tests, or identifiers ending in test', () => {
    const code = "test.describe('x', () => {});\ntest.fixme('y', () => {});\nmytest('z');\n  latest('q');";
    expect(markFixme(code)).toBe(code);
  });
});

describe('weakensAssertions', () => {
  const strong = "await expect(page.getByRole('status')).toHaveText('Invalid email');\nawait expect(page).toHaveURL(/signup/);";

  it('flags a repair that drops an expect call', () => {
    expect(weakensAssertions(strong, "await expect(page).toHaveURL(/signup/);")).toBe(true);
  });

  it('flags a repair that swaps a content matcher for a presence check', () => {
    expect(weakensAssertions(strong, "await expect(page.getByRole('status')).toBeVisible();\nawait expect(page).toHaveURL(/signup/);")).toBe(true);
  });

  it('accepts a repair that only changes locators or expected text', () => {
    expect(weakensAssertions(strong, "await expect(page.getByText('Error')).toHaveText('Please enter a valid email');\nawait expect(page).toHaveURL(/signup/);")).toBe(false);
  });

  it('accepts a repair that adds assertions', () => {
    expect(weakensAssertions(strong, `${strong}\nawait expect(page.getByRole('textbox')).toHaveValue('');`)).toBe(false);
  });

  it('flags a repair that turns live tests into test.fixme', () => {
    expect(weakensAssertions(`test('a', async () => {\n${strong}\n});`, `test.fixme('a', async () => {\n${strong}\n});`)).toBe(true);
  });
});

describe('commentOut', () => {
  it('turns every line into a comment so an unloadable file cannot break the suite', () => {
    const out = commentOut('test(\'a\', () => {\n  oops(\n});');
    expect(out.split('\n').every((l) => l === '' || l.startsWith('//'))).toBe(true);
  });
});
