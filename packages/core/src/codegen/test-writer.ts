import { mkdir, writeFile } from 'fs/promises';
import { join, dirname } from 'path';
import type { PageAnalysis, UserFlow } from '../ai/provider.js';
import { urlToFilename } from './selector-strategy.js';
import { flowFilePath } from '../explorer/app-model.js';
import type { TestAuthor } from './test-author.js';

export interface TestWriterOptions {
  outputDir: string;
  dryRun?: boolean;
}

export interface TestReview {
  accepted: boolean;
  averageScore: number;
  revisions: number;
  issueCount: number;
}

export type TestSource = PageAnalysis | UserFlow;

export interface GeneratedTest {
  filePath: string;
  code: string;
  source: 'page' | 'flow';
  url: string;
  /** What the test was generated from; not serialized */
  origin: TestSource;
  /** Set when the expert jury reviewed this test */
  review?: TestReview;
  /** Set when the jury could not review or revise this test */
  reviewError?: string;
  /** Set when the test was executed against the app */
  run?: {
    passed: boolean;
    repairs: number;
    error?: string;
    /** Every test in the file was skipped or marked fixme */
    quarantined?: boolean;
    /** The repairer judged the app, not the test, to be wrong */
    suspectedDefect?: string;
  };
}

export interface GenerationFailure {
  label: string;
  error: string;
}

function isPage(source: TestSource): source is PageAnalysis {
  return 'elementAnalysis' in source;
}

export class TestWriter {
  constructor(
    private author: TestAuthor,
    private options: TestWriterOptions,
  ) {}

  /** Generates one spec per source; a failure is recorded and skipped rather than aborting the batch. */
  async generate(sources: TestSource[]): Promise<{ tests: GeneratedTest[]; failures: GenerationFailure[] }> {
    const tests: GeneratedTest[] = [];
    const failures: GenerationFailure[] = [];
    const used = new Set<string>();

    for (const origin of sources) {
      const label = isPage(origin) ? origin.url : origin.name;
      try {
        const code = await this.author.generate(origin);
        const relativePath = isPage(origin) ? `${urlToFilename(origin.url)}.spec.ts` : flowFilePath(origin);
        tests.push({
          filePath: uniquePath(join(this.options.outputDir, relativePath), used),
          code,
          source: isPage(origin) ? 'page' : 'flow',
          url: isPage(origin) ? origin.url : origin.startUrl,
          origin,
        });
      } catch (err) {
        failures.push({ label, error: err instanceof Error ? err.message : String(err) });
      }
    }
    return { tests, failures };
  }

  async writeTests(tests: GeneratedTest[]): Promise<void> {
    if (this.options.dryRun) return;
    for (const test of tests) {
      await mkdir(dirname(test.filePath), { recursive: true });
      await writeFile(test.filePath, test.code, 'utf-8');
    }
  }
}

/** Appends -2, -3, … before .spec.ts so specs that map to the same name don't overwrite each other. */
function uniquePath(path: string, used: Set<string>): string {
  let candidate = path;
  for (let n = 2; used.has(candidate); n++) {
    candidate = path.replace(/\.spec\.ts$/, `-${n}.spec.ts`);
  }
  used.add(candidate);
  return candidate;
}
