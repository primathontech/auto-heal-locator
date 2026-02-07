/**
 * playwrightAdapter.ts
 *
 * Provides the `withHealing(page)` wrapper that intercepts per-action
 * locator failures and triggers the healing engine.
 *
 * INTEGRATION RULE:
 *   Healing is per-action, NOT per-test.
 *   Correct:   withHealing(page).click(selector)
 *   Incorrect: heal entire test after failure
 *
 * Enhancements:
 *   - Captures element snapshots on successful locator resolution
 *   - Passes action type to engine for action-aware filtering
 *   - Tracks post-healing outcomes for negative feedback loop
 */

import type { Page, Locator } from 'playwright';
import { classifyFailure, isHealable } from '../engine/failureClassifier';
import {
  FailureContext,
  DomSnapshot,
  SourceLocation,
  createFailureContext,
  truncateHtml,
} from '../context/failureContext';
import { HealingEngine, HealableAction } from '../engine/healingEngine';

/**
 * Healing event payload — emitted after each healing attempt.
 * Can be used to push events to a remote dashboard via POST /api/events.
 */
export interface HealingEventPayload {
  type: 'healing_attempt';
  timestamp: string;
  original: string;
  healed: string | null;
  strategy: string | null;
  success: boolean;
  action: string;
  testFile?: string;
  durationMs?: number;
}

/**
 * Configuration for the healing adapter.
 */
export interface AdapterConfig {
  /** Enable healing (default: true) */
  enabled: boolean;
  /** Timeout for locator resolution in ms (default: 5000) */
  locatorTimeout: number;
  /** Enable verbose logging (default: false) */
  verbose: boolean;
  /** Enable snapshot capture on success (default: true) */
  captureSnapshots: boolean;
  /** Enable negative feedback tracking (default: true) */
  trackOutcomes: boolean;
  /**
   * Optional callback fired after each healing attempt (success or failure).
   * Use this to push events to a remote dashboard server:
   *
   *   onHealingEvent: async (event) => {
   *     await fetch('http://dashboard:4040/api/events', {
   *       method: 'POST',
   *       headers: { 'Content-Type': 'application/json' },
   *       body: JSON.stringify(event),
   *     });
   *   }
   */
  onHealingEvent?: (event: HealingEventPayload) => void | Promise<void>;
}

const DEFAULT_ADAPTER_CONFIG: AdapterConfig = {
  enabled: true,
  locatorTimeout: 5000,
  verbose: false,
  captureSnapshots: true,
  trackOutcomes: true,
};

/**
 * Captures a DOM snapshot from the current page.
 */
async function captureDomSnapshot(page: Page): Promise<DomSnapshot> {
  let html: string;
  try {
    html = await page.content();
    html = truncateHtml(html);
  } catch {
    html = '<html><!-- snapshot capture failed --></html>';
  }

  let title: string;
  try {
    title = await page.title();
  } catch {
    title = 'unknown';
  }

  return {
    html,
    url: page.url(),
    title,
    capturedAt: new Date().toISOString(),
  };
}

/**
 * Extracts source location from an error stack trace.
 * Attempts to find the caller in a .spec.ts or .test.ts file.
 */
function extractSourceLocation(error: Error, action: string): SourceLocation {
  const stack = error.stack || '';
  const lines = stack.split('\n');

  // Look for the first line referencing a spec/test file
  for (const line of lines) {
    const match = line.match(/(?:at\s+.*?\s+\()?(.*?\.(?:spec|test)\.[jt]sx?):(\d+):(\d+)/);
    if (match) {
      return {
        filePath: match[1],
        lineNumber: parseInt(match[2], 10),
        columnNumber: parseInt(match[3], 10),
        action,
      };
    }
  }

  // Fallback: first non-node_modules line with file:line
  for (const line of lines) {
    if (line.includes('node_modules')) continue;
    const match = line.match(/(?:at\s+.*?\s+\()?(.*?\.[jt]sx?):(\d+):(\d+)/);
    if (match) {
      return {
        filePath: match[1],
        lineNumber: parseInt(match[2], 10),
        columnNumber: parseInt(match[3], 10),
        action,
      };
    }
  }

  return {
    filePath: 'unknown',
    lineNumber: 0,
    action,
  };
}

/**
 * Try to capture an element snapshot after a successful action.
 * Non-blocking — failures are silently ignored.
 */
async function captureSnapshotOnSuccess(
  engine: HealingEngine,
  page: Page,
  selector: string
): Promise<void> {
  try {
    const snapshotStore = engine.getSnapshotStore();
    if (snapshotStore && !snapshotStore.has(selector)) {
      await snapshotStore.capture(page, selector);
    }
  } catch {
    // Snapshot capture is optional — never block the test
  }
}

/**
 * The HealingPage proxy wraps a Playwright Page and intercepts
 * locator-based actions to apply healing when resolution fails.
 */
export class HealingPage {
  private readonly page: Page;
  private readonly engine: HealingEngine;
  private readonly config: AdapterConfig;

  /** Collected failure contexts for reporting */
  public readonly failures: FailureContext[] = [];

  constructor(page: Page, engine: HealingEngine, config?: Partial<AdapterConfig>) {
    this.page = page;
    this.engine = engine;
    this.config = { ...DEFAULT_ADAPTER_CONFIG, ...config };
  }

  /**
   * Get the underlying Playwright page (for non-healed operations).
   */
  get rawPage(): Page {
    return this.page;
  }

  /**
   * Execute a locator action with healing support.
   * This is the core per-action healing wrapper.
   */
  private async executeWithHealing<T>(
    selector: string,
    action: HealableAction,
    actionFn: (locator: Locator) => Promise<T>
  ): Promise<T> {
    const locator = this.page.locator(selector);

    // First attempt: try the original locator
    try {
      const result = await actionFn(locator);

      // Success! Capture snapshot for future comparison (non-blocking)
      if (this.config.captureSnapshots) {
        captureSnapshotOnSuccess(this.engine, this.page, selector).catch(() => {});
      }

      return result;
    } catch (originalError) {
      const error = originalError instanceof Error
        ? originalError
        : new Error(String(originalError));

      // If healing is disabled or failure isn't healable, rethrow
      if (!this.config.enabled || !isHealable(error)) {
        throw error;
      }

      if (this.config.verbose) {
        console.log(`[auto-heal] Locator failed: "${selector}" (action: ${action}) — attempting healing...`);
      }

      // Capture context
      const classification = classifyFailure(error);
      const domSnapshot = await captureDomSnapshot(this.page);
      const sourceLocation = extractSourceLocation(error, action);
      const failureCtx = createFailureContext(
        selector,
        classification,
        domSnapshot,
        sourceLocation
      );

      // Attempt healing with action type for filtering
      const healingResult = await this.engine.heal(failureCtx, this.page, action);
      failureCtx.healingResult = healingResult;
      this.failures.push(failureCtx);

      if (healingResult.success && healingResult.healedLocator) {
        if (this.config.verbose) {
          console.log(
            `[auto-heal] Healed: "${selector}" → "${healingResult.healedLocator}" ` +
            `(strategy: ${healingResult.strategyUsed || null}, duration: ${healingResult.durationMs}ms)`
          );
        }

        // Execute the action with the healed locator
        const healedLoc = this.page.locator(healingResult.healedLocator);
        try {
          const result = await actionFn(healedLoc);

          // Post-healing success — report positive outcome
          if (this.config.trackOutcomes) {
            this.engine.reportOutcome(selector, healingResult.healedLocator, true);
          }

          // Capture snapshot of the healed element for future use
          if (this.config.captureSnapshots) {
            captureSnapshotOnSuccess(this.engine, this.page, healingResult.healedLocator).catch(() => {});
          }

          // Emit healing event (success)
          this.emitHealingEvent(selector, healingResult.healedLocator, healingResult.strategyUsed || null, true, action, sourceLocation.filePath, healingResult.durationMs);

          return result;
        } catch (healedError) {
          // Post-healing failure — report negative outcome
          if (this.config.trackOutcomes) {
            this.engine.reportOutcome(selector, healingResult.healedLocator, false);
          }

          // Emit healing event (healed locator also failed)
          this.emitHealingEvent(selector, healingResult.healedLocator, healingResult.strategyUsed || null, false, action, sourceLocation.filePath, healingResult.durationMs);

          if (this.config.verbose) {
            console.log(
              `[auto-heal] Healed locator "${healingResult.healedLocator}" also failed — ` +
              `reporting negative feedback`
            );
          }

          // Rethrow the healed error
          throw healedError;
        }
      }

      // Healing failed — emit event and rethrow original error with context
      this.emitHealingEvent(selector, null, null, false, action, sourceLocation.filePath, healingResult.durationMs);

      const healError = new Error(
        `[auto-heal] Failed to heal locator "${selector}". ` +
        `Tried ${healingResult.candidates.length} candidate(s). ` +
        `Original error: ${error.message}`
      );
      healError.stack = error.stack;
      throw healError;
    }
  }

  /**
   * Emit a healing event via the onHealingEvent callback (non-blocking).
   */
  private emitHealingEvent(
    original: string,
    healed: string | null,
    strategy: string | null,
    success: boolean,
    action: string,
    testFile?: string,
    durationMs?: number
  ): void {
    if (!this.config.onHealingEvent) return;

    const event: HealingEventPayload = {
      type: 'healing_attempt',
      timestamp: new Date().toISOString(),
      original,
      healed,
      strategy,
      success,
      action,
      testFile: testFile !== 'unknown' ? testFile : undefined,
      durationMs,
    };

    try {
      // Fire and forget — never block the test
      const result = this.config.onHealingEvent(event);
      if (result && typeof (result as any).catch === 'function') {
        (result as Promise<void>).catch(() => {});
      }
    } catch {
      // Ignore callback errors
    }
  }

  // ─── Per-Action Healing Wrappers ─────────────────────────────────

  async click(selector: string, options?: { timeout?: number }): Promise<void> {
    return this.executeWithHealing(selector, 'click', (loc) =>
      loc.click({ timeout: options?.timeout ?? this.config.locatorTimeout })
    );
  }

  async fill(selector: string, value: string, options?: { timeout?: number }): Promise<void> {
    return this.executeWithHealing(selector, 'fill', (loc) =>
      loc.fill(value, { timeout: options?.timeout ?? this.config.locatorTimeout })
    );
  }

  async type(selector: string, text: string, options?: { timeout?: number }): Promise<void> {
    return this.executeWithHealing(selector, 'type', (loc) =>
      loc.type(text, { timeout: options?.timeout ?? this.config.locatorTimeout })
    );
  }

  async hover(selector: string, options?: { timeout?: number }): Promise<void> {
    return this.executeWithHealing(selector, 'hover', (loc) =>
      loc.hover({ timeout: options?.timeout ?? this.config.locatorTimeout })
    );
  }

  async check(selector: string, options?: { timeout?: number }): Promise<void> {
    return this.executeWithHealing(selector, 'check', (loc) =>
      loc.check({ timeout: options?.timeout ?? this.config.locatorTimeout })
    );
  }

  async uncheck(selector: string, options?: { timeout?: number }): Promise<void> {
    return this.executeWithHealing(selector, 'uncheck', (loc) =>
      loc.uncheck({ timeout: options?.timeout ?? this.config.locatorTimeout })
    );
  }

  async focus(selector: string, options?: { timeout?: number }): Promise<void> {
    return this.executeWithHealing(selector, 'focus', (loc) =>
      loc.focus({ timeout: options?.timeout ?? this.config.locatorTimeout })
    );
  }

  async press(selector: string, key: string, options?: { timeout?: number }): Promise<void> {
    return this.executeWithHealing(selector, 'press', (loc) =>
      loc.press(key, { timeout: options?.timeout ?? this.config.locatorTimeout })
    );
  }

  async selectOption(
    selector: string,
    values: string | string[],
    options?: { timeout?: number }
  ): Promise<string[]> {
    return this.executeWithHealing(selector, 'selectOption', (loc) =>
      loc.selectOption(values, { timeout: options?.timeout ?? this.config.locatorTimeout })
    );
  }
}

/**
 * Creates a HealingPage wrapper around a Playwright Page.
 *
 * Usage:
 *   const hp = withHealing(page, engine);
 *   await hp.click('#submit-btn');
 */
export function withHealing(
  page: Page,
  engine: HealingEngine,
  config?: Partial<AdapterConfig>
): HealingPage {
  return new HealingPage(page, engine, config);
}
