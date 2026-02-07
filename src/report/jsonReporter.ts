/**
 * jsonReporter.ts
 *
 * Generates JSON reports from healing history and failure contexts.
 *
 * Report includes:
 *  - Test file, line number
 *  - Original locator, healed locator
 *  - Strategy used
 *  - Applied / skipped
 *  - Retry result
 *  - Timestamp
 */

import * as fs from 'fs';
import * as path from 'path';
import { HistoryEntry } from '../history/historyStore';
import { FailureContext } from '../context/failureContext';

/**
 * A single report entry in the JSON output.
 */
export interface JsonReportEntry {
  testFile: string;
  lineNumber: number;
  action: string;
  originalLocator: string;
  healedLocator: string | null;
  strategyUsed: string | null;
  applied: boolean;
  retryResult: 'pass' | 'fail' | 'skipped';
  successCount: number;
  failureCount: number;
  timestamp: string;
}

/**
 * The full JSON report structure.
 */
export interface JsonReport {
  version: 1;
  generatedAt: string;
  totalEntries: number;
  totalHealed: number;
  totalFailed: number;
  entries: JsonReportEntry[];
}

export class JsonReporter {
  /**
   * Generate a JSON report from history entries.
   */
  generate(entries: HistoryEntry[], outputPath: string): JsonReport {
    const report: JsonReport = {
      version: 1,
      generatedAt: new Date().toISOString(),
      totalEntries: entries.length,
      totalHealed: entries.filter((e) => e.successCount > 0).length,
      totalFailed: entries.filter((e) => e.successCount === 0).length,
      entries: entries.map((entry) => ({
        testFile: 'unknown', // History entries don't carry source location
        lineNumber: 0,
        action: 'unknown',
        originalLocator: entry.originalLocator,
        healedLocator: entry.healedLocator,
        strategyUsed: entry.strategy || null,
        applied: false,
        retryResult: entry.successCount > 0 ? ('pass' as const) : ('fail' as const),
        successCount: entry.successCount,
        failureCount: entry.failureCount,
        timestamp: entry.lastUsed,
      })),
    };

    // Write to file
    const dir = path.dirname(outputPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    fs.writeFileSync(outputPath, JSON.stringify(report, null, 2), 'utf-8');
    return report;
  }

  /**
   * Generate a JSON report from failure contexts (richer data).
   * Used when contexts are available from a live test run.
   */
  generateFromContexts(
    contexts: FailureContext[],
    outputPath: string
  ): JsonReport {
    const entries: JsonReportEntry[] = contexts.map((ctx) => ({
      testFile: ctx.sourceLocation.filePath,
      lineNumber: ctx.sourceLocation.lineNumber,
      action: ctx.sourceLocation.action,
      originalLocator: ctx.originalLocator,
      healedLocator: ctx.healingResult?.healedLocator || null,
      strategyUsed: ctx.healingResult?.strategyUsed || null,
      applied: ctx.healingResult?.patchApplied || false,
      retryResult: ctx.healingResult?.retryResult || 'skipped',
      successCount: ctx.healingResult?.success ? 1 : 0,
      failureCount: ctx.healingResult?.success ? 0 : 1,
      timestamp: ctx.timestamp,
    }));

    const report: JsonReport = {
      version: 1,
      generatedAt: new Date().toISOString(),
      totalEntries: entries.length,
      totalHealed: entries.filter((e) => e.healedLocator !== null).length,
      totalFailed: entries.filter((e) => e.healedLocator === null).length,
      entries,
    };

    const dir = path.dirname(outputPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    fs.writeFileSync(outputPath, JSON.stringify(report, null, 2), 'utf-8');
    return report;
  }
}
