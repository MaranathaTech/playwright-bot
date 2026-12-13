import type { Page, Locator } from 'playwright-core';
import { resolveLocator } from './locator-parser.js';
import type { ActionDecision } from '../ai/provider.js';
import { checkNavigation } from './navigation-guard.js';

export type ActionType = 'click' | 'fill' | 'select' | 'hover' | 'press';

export interface ActionResult {
  success: boolean;
  error?: string;
  beforeUrl: string;
  afterUrl: string;
}

export interface InteractionOptions {
  timeout?: number;
  /** Crawl include/exclude rules applied to AI navigation */
  isAllowed?: (url: string) => boolean;
}

export class Interaction {
  private timeout: number;
  private isAllowed?: (url: string) => boolean;

  constructor(options: InteractionOptions = {}) {
    this.timeout = options.timeout ?? 10_000;
    this.isAllowed = options.isAllowed;
  }

  async click(page: Page, selector: string): Promise<ActionResult> {
    return this.execute(page, async () => {
      await resolveLocator(page, selector).click({ timeout: this.timeout });
    });
  }

  async fill(page: Page, selector: string, value: string): Promise<ActionResult> {
    return this.execute(page, async () => {
      await resolveLocator(page, selector).fill(value, { timeout: this.timeout });
    });
  }

  async select(page: Page, selector: string, value: string): Promise<ActionResult> {
    return this.execute(page, async () => {
      await resolveLocator(page, selector).selectOption(value, { timeout: this.timeout });
    });
  }

  async hover(page: Page, selector: string): Promise<ActionResult> {
    return this.execute(page, async () => {
      await resolveLocator(page, selector).hover({ timeout: this.timeout });
    });
  }

  async press(page: Page, selector: string, key: string): Promise<ActionResult> {
    return this.execute(page, async () => {
      await resolveLocator(page, selector).press(key, { timeout: this.timeout });
    });
  }

  /** Executes an AI action decision; `done` is a no-op and relative navigate targets resolve against the page. */
  async perform(page: Page, decision: ActionDecision): Promise<ActionResult> {
    const selector = decision.selector ?? '';
    switch (decision.action) {
      case 'click': return this.click(page, selector);
      case 'fill': return this.fill(page, selector, decision.value ?? '');
      case 'select': return this.select(page, selector, decision.value ?? '');
      case 'hover': return this.hover(page, selector);
      case 'press': return this.press(page, selector, decision.value ?? 'Enter');
      case 'navigate': {
        const check = checkNavigation(decision.value ?? selector, page.url(), this.isAllowed);
        if (!check.allowed) {
          return { success: false, error: `Navigation blocked: ${check.reason}`, beforeUrl: page.url(), afterUrl: page.url() };
        }
        return this.execute(page, async () => {
          await page.goto(check.url, { waitUntil: 'domcontentloaded', timeout: this.timeout });
        });
      }
      case 'done':
        return { success: true, beforeUrl: page.url(), afterUrl: page.url() };
    }
  }

  private async execute(page: Page, action: () => Promise<void>): Promise<ActionResult> {
    const beforeUrl = page.url();
    try {
      await action();
      // Brief wait for any navigation/state changes
      await page.waitForTimeout(500);
      return { success: true, beforeUrl, afterUrl: page.url() };
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : String(err),
        beforeUrl,
        afterUrl: page.url(),
      };
    }
  }
}
