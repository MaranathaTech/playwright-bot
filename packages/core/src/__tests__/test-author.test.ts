import { describe, it, expect } from 'vitest';
import { TestAuthor } from '../codegen/test-author.js';
import type { CompletionRequest, ModelClient } from '../ai/model-client.js';
import type { UserFlow } from '../ai/provider.js';
import type { Verdict } from '../judge/jury.js';

class EchoClient implements ModelClient {
  requests: CompletionRequest[] = [];
  constructor(private reply: string) {}
  async completeText(req: CompletionRequest): Promise<string> {
    this.requests.push(req);
    return this.reply;
  }
}

const flow: UserFlow = { name: 'Visitor: Sign up', startUrl: 'https://x.test/', endUrl: 'https://x.test/', success: true, steps: [] };
const noDelay = { delay: async () => {} };

describe('TestAuthor', () => {
  it('generates code from the test-generation prompt and ensures the Playwright import', async () => {
    const client = new EchoClient("```ts\ntest('a', async () => {});\n```");
    const code = await new TestAuthor(client, noDelay).generate(flow);
    expect(client.requests[0].prompt).toContain('**Flow Name:** Visitor: Sign up');
    expect(code).toBe("import { test, expect } from '@playwright/test';\n\ntest('a', async () => {});");
  });

  it('revises code with the jury feedback', async () => {
    const client = new EchoClient("test('better', async () => {});");
    const verdict: Verdict = {
      accepted: false, averageScore: 4, vetoed: false, acceptVotes: 0, critiques: [], failedJudges: [],
      issues: [{ severity: 'major', judge: 'qa-lead', target: 'overall', message: 'no assertion' }],
    };
    const code = await new TestAuthor(client, noDelay).revise("test('a', async () => {});", verdict, 'ctx');
    expect(client.requests[0].prompt).toContain('no assertion');
    expect(code).toContain("test('better'");
    expect(code).toContain("from '@playwright/test'");
  });
});

describe('TestAuthor.repair', () => {
  it('sends the failing code, error, failure page, screenshot and previous attempt, and returns a diagnosis', async () => {
    const client = new EchoClient(JSON.stringify({ diagnosis: 'Test Wrong', evidence: 'heading text differs', code: "```ts\ntest('fixed', async () => {});\n```" }));
    const shot = Buffer.from('png');
    const result = await new TestAuthor(client, noDelay).repair("test('a', async () => {});", "Timeout: getByText('Welcome') not found", 'Observed final page: - status: Hello', {
      failurePage: '- heading "Hi there"', screenshot: shot, previousError: 'earlier: locator not found',
    });
    const [req] = client.requests;
    expect(req.prompt).toContain("test('a', async () => {});");
    expect(req.prompt).toContain("getByText('Welcome') not found");
    expect(req.prompt).toContain('- status: Hello');
    expect(req.prompt).toContain('- heading "Hi there"');
    expect(req.prompt).toContain('earlier: locator not found');
    expect(req.prompt).toMatch(/app_wrong/);
    expect(req.images).toEqual([shot]);
    expect(result.diagnosis).toBe('test_wrong');
    expect(result.evidence).toBe('heading text differs');
    expect(result.code).toContain("test('fixed'");
    expect(result.code).toContain("from '@playwright/test'");
  });
});
