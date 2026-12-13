import { describe, it, expect } from 'vitest';
import { summarizeChange } from '../explorer/observation.js';

const page = (url: string, aria: string) => ({ url, ariaSnapshot: aria });

describe('summarizeChange', () => {
  it('reports no visible change when URL and snapshot are identical', () => {
    expect(summarizeChange(page('/a', '- button "Go"'), page('/a', '- button "Go"'))).toBe('No visible change');
  });

  it('reports a URL change', () => {
    expect(summarizeChange(page('https://x.test/a', ''), page('https://x.test/b', ''))).toContain('URL changed to https://x.test/b');
  });

  it('lists newly visible lines, prioritizing alerts and status messages', () => {
    const before = '- heading "Sign up"\n- textbox "Email"';
    const after = '- heading "Sign up"\n- textbox "Email"\n- paragraph: footer\n- status: Invalid email';
    const summary = summarizeChange(page('/s', before), page('/s', after));
    expect(summary).toContain('status: Invalid email');
    expect(summary.indexOf('status: Invalid email')).toBeLessThan(summary.indexOf('footer'));
  });

  it('caps the number and length of reported lines', () => {
    const after = Array.from({ length: 20 }, (_, i) => `- text: ${'x'.repeat(300)}${i}`).join('\n');
    const summary = summarizeChange(page('/a', ''), page('/a', after));
    expect(summary.split(' | ').length).toBeLessThanOrEqual(5);
    expect(summary.length).toBeLessThan(800);
  });

  it('reports removed elements when nothing was added', () => {
    expect(summarizeChange(page('/a', '- dialog "Cookies"\n- button "OK"'), page('/a', '- button "OK"')))
      .toContain('1 element(s) removed');
  });
});
