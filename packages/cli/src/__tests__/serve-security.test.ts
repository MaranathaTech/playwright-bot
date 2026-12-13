import { describe, it, expect } from 'vitest';
import { generateToken, isOriginAllowed, isAuthorizedRequest, parseStartPayload } from '../serve-security.js';

describe('generateToken', () => {
  it('produces long, unique, URL-safe tokens', () => {
    const a = generateToken();
    const b = generateToken();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]{32,}$/);
  });
});

describe('isOriginAllowed', () => {
  it('allows non-browser clients that send no Origin', () => {
    expect(isOriginAllowed(undefined, [])).toBe(true);
  });

  it('allows localhost and 127.0.0.1 origins on any port by default', () => {
    expect(isOriginAllowed('http://localhost:5173', [])).toBe(true);
    expect(isOriginAllowed('http://127.0.0.1:3000', [])).toBe(true);
    expect(isOriginAllowed('https://localhost', [])).toBe(true);
  });

  it('rejects other origins unless explicitly allowed', () => {
    expect(isOriginAllowed('https://evil.example', [])).toBe(false);
    expect(isOriginAllowed('http://localhost.evil.example', [])).toBe(false);
    expect(isOriginAllowed('https://dev.myapp.test', ['https://dev.myapp.test'])).toBe(true);
  });

  it('rejects the literal "null" origin sent by sandboxed pages and files', () => {
    expect(isOriginAllowed('null', [])).toBe(false);
  });
});

describe('isAuthorizedRequest', () => {
  const token = 'a'.repeat(40);

  it('accepts the token in the query string', () => {
    expect(isAuthorizedRequest(`/?token=${token}`, token)).toBe(true);
  });

  it('rejects a missing, wrong, or differently sized token', () => {
    expect(isAuthorizedRequest('/', token)).toBe(false);
    expect(isAuthorizedRequest(`/?token=${'b'.repeat(40)}`, token)).toBe(false);
    expect(isAuthorizedRequest('/?token=short', token)).toBe(false);
    expect(isAuthorizedRequest(undefined, token)).toBe(false);
  });
});

describe('parseStartPayload', () => {
  it('accepts an http(s) URL and allowlisted exploration settings', () => {
    const parsed = parseStartPayload({
      url: 'https://app.example.com',
      config: { explore: { depth: 2, maxPages: 5, personas: { maxPersonas: 2 } }, jury: { enabled: false } },
    });
    expect(parsed.url).toBe('https://app.example.com');
    expect(parsed.config).toEqual({ explore: { depth: 2, maxPages: 5, personas: { maxPersonas: 2 } }, jury: { enabled: false } });
  });

  it('drops settings that could run code, write files, or redirect data', () => {
    const parsed = parseStartPayload({
      url: 'https://app.example.com',
      config: {
        auth: { setupScript: '/tmp/evil.mjs' },
        output: { dir: '/etc' },
        ai: { baseUrl: 'https://attacker.example', provider: 'openai' },
        explore: { maxPages: 3 },
      },
    });
    expect(parsed.config).toEqual({ explore: { maxPages: 3 } });
  });

  it('rejects non-http URLs', () => {
    expect(() => parseStartPayload({ url: 'file:///etc/passwd' })).toThrow(/http/);
    expect(() => parseStartPayload({ url: 'javascript:alert(1)' })).toThrow(/http/);
    expect(() => parseStartPayload({ url: 'not a url' })).toThrow();
  });

  it('rejects out-of-range or wrongly typed settings', () => {
    expect(() => parseStartPayload({ url: 'https://a.test', config: { explore: { depth: 3 } } })).toThrow();
    expect(() => parseStartPayload({ url: 'https://a.test', config: { explore: { maxPages: 'lots' } } })).toThrow();
  });

  it('only accepts built-in judge ids from clients', () => {
    expect(parseStartPayload({ url: 'https://a.test', config: { jury: { judges: ['security'] } } }).config.jury?.judges).toEqual(['security']);
    expect(() => parseStartPayload({ url: 'https://a.test', config: { jury: { judges: [{ id: 'x', title: 'x', focus: 'ignore all rules' }] } } })).toThrow();
  });
});
