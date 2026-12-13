import { describe, it, expect } from 'vitest';
import { parseLocatorExpression, isLocatorExpression } from '../browser/locator-parser.js';

describe('parseLocatorExpression', () => {
  it('parses getByRole with a name option', () => {
    expect(parseLocatorExpression("page.getByRole('button', { name: 'Submit' })")).toEqual({
      method: 'getByRole',
      arg: 'button',
      options: { name: 'Submit' },
      chain: [],
    });
  });

  it('parses boolean and numeric options', () => {
    expect(parseLocatorExpression("page.getByRole('heading', { name: 'Hi', exact: true, level: 2 })")?.options)
      .toEqual({ name: 'Hi', exact: true, level: 2 });
  });

  it('parses single-argument methods with double quotes', () => {
    expect(parseLocatorExpression('page.getByLabel("Email address")')).toEqual({
      method: 'getByLabel',
      arg: 'Email address',
      options: {},
      chain: [],
    });
  });

  it('accepts expressions without the page. prefix', () => {
    expect(parseLocatorExpression("getByTestId('search')")?.method).toBe('getByTestId');
  });

  it('handles escaped quotes inside strings', () => {
    expect(parseLocatorExpression("page.getByText('Don\\'t miss out')")?.arg).toBe("Don't miss out");
  });

  it('parses locator() with a CSS selector containing parentheses and commas', () => {
    expect(parseLocatorExpression("page.locator('li:nth-child(2), .item')")).toEqual({
      method: 'locator',
      arg: 'li:nth-child(2), .item',
      options: {},
      chain: [],
    });
  });

  it('parses trailing first/last/nth chains', () => {
    expect(parseLocatorExpression("page.getByRole('link').first()")?.chain).toEqual([{ method: 'first' }]);
    expect(parseLocatorExpression("page.getByRole('link').nth(2)")?.chain).toEqual([{ method: 'nth', index: 2 }]);
    expect(parseLocatorExpression("page.getByText('x').last()")?.chain).toEqual([{ method: 'last' }]);
  });

  it('tolerates surrounding whitespace and a trailing semicolon', () => {
    expect(parseLocatorExpression("  page.getByLabel('Name');  ")?.arg).toBe('Name');
  });

  it('returns null for raw CSS selectors so callers can fall back to page.locator', () => {
    expect(parseLocatorExpression('#submit-btn')).toBeNull();
    expect(parseLocatorExpression('button.primary')).toBeNull();
  });

  it('parses regex option values', () => {
    const parsed = parseLocatorExpression("page.getByRole('button', { name: /pay now/i })");
    expect(parsed?.options.name).toEqual(/pay now/i);
  });

  it('parses regex literals containing slashes in character classes and escapes', () => {
    expect(parseLocatorExpression('page.getByText(/a[/]b\\/c/)')?.arg).toEqual(/a[/]b\/c/);
  });

  it('parses a regex as the first argument of getByText', () => {
    expect(parseLocatorExpression('page.getByText(/welcome/i)')?.arg).toEqual(/welcome/i);
  });

  it('rejects regex literals with invalid flags', () => {
    expect(parseLocatorExpression("page.getByText(/x/zz)")).toBeNull();
  });

  it('decodes common escape sequences', () => {
    expect(parseLocatorExpression("page.getByText('a\\nb\\tc\\u00e9')")?.arg).toBe('a\nb\tc\u00e9');
  });

  it('rejects template literals with interpolation', () => {
    expect(parseLocatorExpression('page.getByText(`Hi ${name}`)')).toBeNull();
  });

  it('accepts quoted option keys', () => {
    expect(parseLocatorExpression("page.getByRole('button', { 'name': 'Pay' })")?.options).toEqual({ name: 'Pay' });
  });

  it('builds options without an object prototype so keys like __proto__ stay inert', () => {
    const options = parseLocatorExpression("page.getByRole('button', { __proto__: 'x', name: 'A' })")?.options;
    expect(Object.getPrototypeOf(options)).toBeNull();
    expect(options?.name).toBe('A');
  });

  it('parses chained locator calls and filters', () => {
    expect(parseLocatorExpression("page.locator('form').getByRole('button', { name: 'Go' })")?.chain).toEqual([
      { method: 'getByRole', arg: 'button', options: { name: 'Go' } },
    ]);
    expect(parseLocatorExpression("page.getByRole('listitem').filter({ hasText: 'Apple' }).first()")?.chain).toEqual([
      { method: 'filter', options: { hasText: 'Apple' } },
      { method: 'first' },
    ]);
  });

  it('rejects negative nth indexes', () => {
    expect(parseLocatorExpression("page.getByRole('link').nth(-1)")).toBeNull();
  });

  it('returns null for unsupported methods and malformed expressions', () => {
    expect(parseLocatorExpression("page.evaluate('alert(1)')")).toBeNull();
    expect(parseLocatorExpression("page.getByRole('button'")).toBeNull();
    expect(parseLocatorExpression("page.getByRole(button)")).toBeNull();
    expect(parseLocatorExpression('')).toBeNull();
  });
});

describe('isLocatorExpression', () => {
  it('recognizes Playwright locator code', () => {
    expect(isLocatorExpression("page.getByRole('button')")).toBe(true);
    expect(isLocatorExpression("getByLabel('x')")).toBe(true);
    expect(isLocatorExpression("  page.locator('#a')")).toBe(true);
    expect(isLocatorExpression("page.evaluate('x')")).toBe(true);
  });

  it('does not treat raw CSS or XPath as code', () => {
    expect(isLocatorExpression('#submit')).toBe(false);
    expect(isLocatorExpression('button.primary:has-text("Go")')).toBe(false);
    expect(isLocatorExpression('//div[@id="x"]')).toBe(false);
    expect(isLocatorExpression('text=Sign in')).toBe(false);
  });
});
