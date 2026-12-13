import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { chromium } from 'playwright-core';
import type { Browser, Page } from 'playwright-core';
import { resolveLocator } from '../../browser/locator-parser.js';

const HTML = `
  <h1>Store</h1>
  <h2>Deals</h2>
  <label for="email">Email address</label><input id="email" placeholder="you@example.com" />
  <img src="data:," alt="Company logo" />
  <span title="Help text">?</span>
  <button data-testid="buy">Pay now</button>
  <button>Pay later</button>
  <ul><li>Apple</li><li>Banana</li><li>Cherry</li></ul>
  <form id="f"><button>Go</button></form>
  <p>Welcome back</p><p>Welcome back, friend</p>
`;

let browser: Browser;
let page: Page;

beforeAll(async () => {
  browser = await chromium.launch();
  page = await browser.newPage();
  await page.setContent(HTML);
});

afterAll(async () => {
  await browser.close();
});

const count = (expr: string) => resolveLocator(page, expr).count();
const text = (expr: string) => resolveLocator(page, expr).textContent();

describe('resolveLocator against a real page', () => {
  it.each([
    ["page.getByRole('button', { name: 'Pay now' })", 1],
    ["page.getByRole('button', { name: /^pay/i })", 2],
    ["page.getByRole('heading', { level: 2 })", 1],
    ["page.getByLabel('Email address')", 1],
    ["page.getByPlaceholder('you@example.com')", 1],
    ["page.getByAltText('Company logo')", 1],
    ["page.getByTitle('Help text')", 1],
    ["page.getByTestId('buy')", 1],
    ["page.getByText('Welcome back')", 2],
    ["page.getByText('Welcome back', { exact: true })", 1],
    ["page.locator('li')", 3],
    ["page.locator('#f').getByRole('button')", 1],
    ["page.getByRole('listitem').filter({ hasText: 'Banana' })", 1],
    ['#email', 1],
  ])('%s matches %i element(s)', async (expr, expected) => {
    expect(await count(expr)).toBe(expected);
  });

  it('applies first, last and nth', async () => {
    expect(await text("page.getByRole('listitem').first()")).toBe('Apple');
    expect(await text("page.getByRole('listitem').last()")).toBe('Cherry');
    expect(await text("page.getByRole('listitem').nth(1)")).toBe('Banana');
  });

  it('throws a clear error for code it cannot parse instead of passing it to CSS', () => {
    expect(() => resolveLocator(page, "page.getByRole('button').click()")).toThrow(/Unsupported locator expression/);
    expect(() => resolveLocator(page, "page.evaluate('x')")).toThrow(/Unsupported locator expression/);
  });
});
