import { describe, it, expect } from 'vitest';
import { checkNavigation } from '../browser/navigation-guard.js';

const current = 'https://app.example.com/signup';

describe('checkNavigation', () => {
  it('allows same-origin http(s) targets, resolving relative paths', () => {
    expect(checkNavigation('/dashboard', current)).toEqual({ allowed: true, url: 'https://app.example.com/dashboard' });
    expect(checkNavigation('https://app.example.com/a?b=1', current).allowed).toBe(true);
  });

  it('blocks non-http schemes', () => {
    expect(checkNavigation('file:///etc/hostname', current)).toMatchObject({ allowed: false, reason: expect.stringMatching(/scheme/) });
    expect(checkNavigation('javascript:alert(1)', current).allowed).toBe(false);
    expect(checkNavigation('data:text/html,hi', current).allowed).toBe(false);
  });

  it('blocks other origins, including cloud metadata endpoints', () => {
    expect(checkNavigation('https://evil.example/', current)).toMatchObject({ allowed: false, reason: expect.stringMatching(/origin/) });
    expect(checkNavigation('http://169.254.169.254/latest/meta-data', current).allowed).toBe(false);
    expect(checkNavigation('http://app.example.com/', current).allowed).toBe(false);
  });

  it('applies crawl include/exclude rules', () => {
    const isAllowed = (u: string) => !u.includes('/logout');
    expect(checkNavigation('/logout', current, isAllowed)).toMatchObject({ allowed: false, reason: expect.stringMatching(/excluded/) });
    expect(checkNavigation('/home', current, isAllowed).allowed).toBe(true);
  });

  it('blocks unparseable targets', () => {
    expect(checkNavigation('http://[bad', current).allowed).toBe(false);
  });
});
