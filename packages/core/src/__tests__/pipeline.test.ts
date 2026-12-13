import { describe, it, expect } from 'vitest';
import { join } from 'path';
import { buildManifestEntries, toSerializableReport } from '../codegen/pipeline.js';
import type { GeneratedTest } from '../codegen/test-writer.js';
import type { ExplorationResult } from '../explorer/explorer.js';
import type { PageAnalysis, UserFlow } from '../ai/provider.js';

const outputDir = join('out', 'tests');
const pageAnalysis = {
  url: 'https://x.test/signup',
  title: 'Sign up',
  screenshot: Buffer.from('png'),
  ariaSnapshot: '- heading "Sign up"',
  timestamp: 0,
  elementAnalysis: { pageDescription: '', elements: [], testScenarios: [], formFlows: [] },
} satisfies PageAnalysis;

const flow: UserFlow = {
  name: 'Visitor: Bad email',
  startUrl: 'https://x.test/signup',
  endUrl: 'https://x.test/signup',
  success: true,
  steps: [{ action: 'click', reasoning: 'r', url: 'https://x.test/signup', timestamp: 0, screenshot: Buffer.from('s') }],
};

describe('buildManifestEntries', () => {
  const now = new Date('2026-12-13T00:00:00Z');
  const tests: GeneratedTest[] = [
    { filePath: join(outputDir, 'signup.spec.ts'), code: '', source: 'page', url: pageAnalysis.url, origin: pageAnalysis },
    { filePath: join(outputDir, 'flows', 'visitor', 'negative-bad-email.spec.ts'), code: '', source: 'flow', url: flow.startUrl, origin: flow },
  ];

  it('stores paths relative to the output dir with forward slashes', () => {
    expect(buildManifestEntries(tests, [pageAnalysis], outputDir, now).map((e) => e.filePath)).toEqual([
      'signup.spec.ts',
      'flows/visitor/negative-bad-email.spec.ts',
    ]);
  });

  it('records the page ARIA baseline only for page tests', () => {
    const [pageEntry, flowEntry] = buildManifestEntries(tests, [pageAnalysis], outputDir, now);
    expect(pageEntry.ariaSnapshot).toBe('- heading "Sign up"');
    expect(flowEntry.ariaSnapshot).toBe('');
  });

  it('stamps generation time, source and slug', () => {
    const [entry] = buildManifestEntries(tests, [pageAnalysis], outputDir, now);
    expect(entry).toMatchObject({ generatedAt: '2026-12-13T00:00:00.000Z', source: 'page', slug: 'signup' });
  });
});

describe('toSerializableReport', () => {
  const result: ExplorationResult = {
    pages: [pageAnalysis],
    flows: [flow],
    appModel: { productSummary: 'Acme', personas: [], journeys: [] },
    startUrl: 'https://x.test/',
    duration: 5,
    pagesExplored: 1,
  };

  it('drops screenshot buffers but keeps everything else, including the app model', () => {
    const report = toSerializableReport(result);
    expect(report.pages[0]).not.toHaveProperty('screenshot');
    expect(report.pages[0].ariaSnapshot).toBe('- heading "Sign up"');
    expect(report.flows[0].steps[0]).not.toHaveProperty('screenshot');
    expect(report.appModel?.productSummary).toBe('Acme');
    expect(JSON.parse(JSON.stringify(report)).flows[0].name).toBe('Visitor: Bad email');
  });
});
