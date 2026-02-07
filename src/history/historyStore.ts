/**
 * historyStore.ts
 *
 * File-based JSON history store for healing results.
 *
 * Stores per-locator healing records:
 *  - originalLocator
 *  - healedLocator
 *  - domFingerprint
 *  - successCount / failureCount
 *  - lastUsed timestamp
 *
 * Ranking is by past success count then similarity score (handled by engine).
 * No ML. No prediction. Just simple counts.
 */

import * as fs from 'fs';
import * as path from 'path';

/**
 * A single history entry for a healed locator.
 */
export interface HistoryEntry {
  originalLocator: string;
  healedLocator: string;
  domFingerprint: string;
  strategy?: string;
  successCount: number;
  failureCount: number;
  lastUsed: string;
}

/**
 * The full history file structure.
 */
export interface HistoryData {
  version: 1;
  entries: HistoryEntry[];
}

/**
 * File-based history store.
 */
export class HistoryStore {
  private readonly filePath: string;
  private data: HistoryData;

  constructor(filePath: string) {
    this.filePath = filePath;
    this.data = this.load();
  }

  /**
   * Load history from disk. Returns empty data if file doesn't exist.
   */
  private load(): HistoryData {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf-8');
        const parsed = JSON.parse(raw) as HistoryData;
        if (parsed.version === 1 && Array.isArray(parsed.entries)) {
          return parsed;
        }
      }
    } catch (err) {
      console.warn(`[auto-heal] Failed to load history from ${this.filePath}:`, err);
    }

    return { version: 1, entries: [] };
  }

  /**
   * Persist history to disk.
   */
  private save(): void {
    try {
      const dir = path.dirname(this.filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf-8');
    } catch (err) {
      console.warn(`[auto-heal] Failed to save history to ${this.filePath}:`, err);
    }
  }

  /**
   * Look up all past heals for a given original locator.
   * Returns entries sorted by successCount descending.
   */
  lookup(originalLocator: string): HistoryEntry[] {
    return this.data.entries
      .filter((e) => e.originalLocator === originalLocator)
      .sort((a, b) => b.successCount - a.successCount);
  }

  /**
   * Record a successful heal.
   */
  recordSuccess(
    originalLocator: string,
    healedLocator: string,
    domFingerprint: string,
    strategy?: string
  ): void {
    const existing = this.findEntry(originalLocator, healedLocator);

    if (existing) {
      existing.successCount += 1;
      existing.lastUsed = new Date().toISOString();
      existing.domFingerprint = domFingerprint;
      if (strategy) {
        existing.strategy = strategy;
      }
    } else {
      this.data.entries.push({
        originalLocator,
        healedLocator,
        domFingerprint,
        strategy,
        successCount: 1,
        failureCount: 0,
        lastUsed: new Date().toISOString(),
      });
    }

    this.save();
  }

  /**
   * Record a failed heal attempt.
   */
  recordFailure(
    originalLocator: string,
    healedLocator: string,
    domFingerprint: string
  ): void {
    const existing = this.findEntry(originalLocator, healedLocator);

    if (existing) {
      existing.failureCount += 1;
      existing.lastUsed = new Date().toISOString();
    } else {
      this.data.entries.push({
        originalLocator,
        healedLocator,
        domFingerprint,
        successCount: 0,
        failureCount: 1,
        lastUsed: new Date().toISOString(),
      });
    }

    this.save();
  }


  /**
   * Record the outcome of a post-heal validation (e.g., visual validation).
   * If validation passed, increment successCount; otherwise increment failureCount.
   */
  recordPostHealOutcome(
    originalLocator: string,
    healedLocator: string,
    domFingerprint: string,
    passed: boolean,
    strategy?: string
  ): void {
    const existing = this.findEntry(originalLocator, healedLocator);

    if (existing) {
      if (passed) {
        existing.successCount += 1;
      } else {
        existing.failureCount += 1;
      }
      existing.lastUsed = new Date().toISOString();
    } else {
      this.data.entries.push({
        originalLocator,
        healedLocator,
        domFingerprint,
        strategy,
        successCount: passed ? 1 : 0,
        failureCount: passed ? 0 : 1,
        lastUsed: new Date().toISOString(),
      });
    }

    this.save();
  }

  /**
   * Find an existing entry by original + healed locator pair.
   */
  private findEntry(
    originalLocator: string,
    healedLocator: string
  ): HistoryEntry | undefined {
    return this.data.entries.find(
      (e) =>
        e.originalLocator === originalLocator &&
        e.healedLocator === healedLocator
    );
  }

  /**
   * Get all entries (for reporting).
   */
  getAllEntries(): HistoryEntry[] {
    return [...this.data.entries];
  }

  /**
   * Get the count of total entries.
   */
  get size(): number {
    return this.data.entries.length;
  }

  /**
   * Clear all history (for testing).
   */
  clear(): void {
    this.data = { version: 1, entries: [] };
    this.save();
  }
}
