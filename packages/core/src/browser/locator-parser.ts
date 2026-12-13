import type { Locator, Page } from 'playwright-core';

const METHODS = [
  'getByRole', 'getByLabel', 'getByText', 'getByTestId',
  'getByPlaceholder', 'getByAltText', 'getByTitle', 'locator',
] as const;

type LocatorMethod = (typeof METHODS)[number];
type Value = string | number | boolean | RegExp;
type Options = Record<string, Value>;

type ChainCall =
  | { method: LocatorMethod; arg: string | RegExp; options: Options }
  | { method: 'filter'; options: Options }
  | { method: 'first' }
  | { method: 'last' }
  | { method: 'nth'; index: number };

export interface ParsedLocator {
  method: LocatorMethod;
  arg: string | RegExp;
  options: Options;
  chain: ChainCall[];
}

const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', '0': '\0' };

class Cursor {
  private pos = 0;
  constructor(private src: string) {}

  private skipWs(): void {
    while (/\s/.test(this.src[this.pos] ?? '')) this.pos++;
  }

  eat(token: string): boolean {
    this.skipWs();
    if (!this.src.startsWith(token, this.pos)) return false;
    this.pos += token.length;
    return true;
  }

  identifier(): string | null {
    this.skipWs();
    const match = /^[A-Za-z_$][\w$]*/.exec(this.src.slice(this.pos));
    if (!match) return null;
    this.pos += match[0].length;
    return match[0];
  }

  string(): string | null {
    this.skipWs();
    const quote = this.src[this.pos];
    if (quote !== "'" && quote !== '"' && quote !== '`') return null;
    let out = '';
    for (let i = this.pos + 1; i < this.src.length; i++) {
      const ch = this.src[i];
      if (ch === quote) {
        this.pos = i + 1;
        return out;
      }
      if (quote === '`' && ch === '$' && this.src[i + 1] === '{') return null;
      if (ch !== '\\') {
        out += ch;
        continue;
      }
      const next = this.src[++i];
      if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(this.src.slice(i + 1, i + 5))) {
        out += String.fromCharCode(parseInt(this.src.slice(i + 1, i + 5), 16));
        i += 4;
      } else if (next !== undefined) {
        out += ESCAPES[next] ?? next;
      }
    }
    return null;
  }

  regex(): RegExp | null {
    this.skipWs();
    if (this.src[this.pos] !== '/') return null;
    let inClass = false;
    for (let i = this.pos + 1; i < this.src.length; i++) {
      const ch = this.src[i];
      if (ch === '\\') { i++; continue; }
      if (ch === '[') inClass = true;
      else if (ch === ']') inClass = false;
      else if (ch === '/' && !inClass) {
        const body = this.src.slice(this.pos + 1, i);
        const flags = /^[a-z]*/.exec(this.src.slice(i + 1))![0];
        if (!body || !/^[dgimsuy]*$/.test(flags)) return null;
        try {
          const re = new RegExp(body, flags);
          this.pos = i + 1 + flags.length;
          return re;
        } catch {
          return null;
        }
      }
    }
    return null;
  }

  number(): number | null {
    this.skipWs();
    const match = /^\d+/.exec(this.src.slice(this.pos));
    if (!match) return null;
    this.pos += match[0].length;
    return Number(match[0]);
  }

  stringOrRegex(): string | RegExp | null {
    return this.string() ?? this.regex();
  }

  value(): Value | null {
    const text = this.stringOrRegex();
    if (text !== null) return text;
    if (this.eat('true')) return true;
    if (this.eat('false')) return false;
    return this.number();
  }

  atEnd(): boolean {
    this.skipWs();
    return this.pos >= this.src.length;
  }
}

function parseOptions(c: Cursor): Options | null {
  // Null prototype: keys come from model output and must never touch Object.prototype.
  const options: Options = Object.create(null);
  if (!c.eat('{')) return null;
  if (c.eat('}')) return options;
  for (;;) {
    const key = c.identifier() ?? c.string();
    if (!key || !c.eat(':')) return null;
    const value = c.value();
    if (value === null) return null;
    options[key] = value;
    if (c.eat('}')) return options;
    if (!c.eat(',')) return null;
    if (c.eat('}')) return options;
  }
}

function isMethod(name: string | null): name is LocatorMethod {
  return name !== null && (METHODS as readonly string[]).includes(name);
}

/** Parses `(arg[, {options}])` after a locator method name. */
function parseMethodArgs(c: Cursor): { arg: string | RegExp; options: Options } | null {
  if (!c.eat('(')) return null;
  const arg = c.stringOrRegex();
  if (arg === null) return null;
  let options: Options = Object.create(null);
  if (c.eat(',')) {
    const parsed = parseOptions(c);
    if (!parsed) return null;
    options = parsed;
  }
  return c.eat(')') ? { arg, options } : null;
}

function parseChainCall(c: Cursor): ChainCall | null {
  const name = c.identifier();
  if (isMethod(name)) {
    const args = parseMethodArgs(c);
    return args && { method: name, ...args };
  }
  if (!c.eat('(')) return null;
  let call: ChainCall | null = null;
  if (name === 'first' || name === 'last') {
    call = { method: name };
  } else if (name === 'nth') {
    const index = c.number();
    if (index !== null) call = { method: 'nth', index };
  } else if (name === 'filter') {
    const options = parseOptions(c);
    if (options) call = { method: 'filter', options };
  }
  return call && c.eat(')') ? call : null;
}

/**
 * Parses an AI-produced Playwright locator expression such as
 * `page.getByRole('button', { name: /pay/i }).first()`. Returns null for anything
 * it does not understand; it never evaluates code.
 */
export function parseLocatorExpression(expression: string): ParsedLocator | null {
  const c = new Cursor(expression.trim().replace(/;$/, ''));
  if (c.eat('page') && !c.eat('.')) return null;

  const method = c.identifier();
  if (!isMethod(method)) return null;
  const args = parseMethodArgs(c);
  if (!args) return null;

  const chain: ChainCall[] = [];
  while (c.eat('.')) {
    const call = parseChainCall(c);
    if (!call) return null;
    chain.push(call);
  }
  return c.atEnd() ? { method, ...args, chain } : null;
}

/** True when the string is JavaScript call syntax rather than a raw CSS/XPath/text selector. */
export function isLocatorExpression(selector: string): boolean {
  return /^\s*(?:page\.)?[A-Za-z_$][\w$]*\s*\(/.test(selector);
}

type Callable = (arg: unknown, options?: object) => Locator;

export function resolveLocator(page: Page, expression: string): Locator {
  const parsed = parseLocatorExpression(expression);
  if (!parsed) {
    if (isLocatorExpression(expression)) {
      throw new Error(`Unsupported locator expression: ${expression}`);
    }
    return page.locator(expression);
  }

  // Playwright's per-method option types differ; the parser only emits plain values they accept.
  let locator = (page[parsed.method] as unknown as Callable).call(page, parsed.arg, { ...parsed.options });
  for (const call of parsed.chain) {
    switch (call.method) {
      case 'first': locator = locator.first(); break;
      case 'last': locator = locator.last(); break;
      case 'nth': locator = locator.nth(call.index); break;
      case 'filter': locator = locator.filter({ ...call.options }); break;
      default: locator = (locator[call.method] as unknown as Callable).call(locator, call.arg, { ...call.options });
    }
  }
  return locator;
}
