/**
 * htmlReporter.ts
 *
 * Generates a self-contained HTML report from healing history.
 * Includes the same data points as the JSON report but rendered
 * as a readable, styled HTML page.
 */

import * as fs from 'fs';
import * as path from 'path';
import { HistoryEntry } from '../history/historyStore';
import { FailureContext } from '../context/failureContext';

export class HtmlReporter {
  /**
   * Generate an HTML report from history entries.
   */
  generate(entries: HistoryEntry[], outputPath: string): void {
    const rows = entries.map((entry) => this.historyEntryToRow(entry));
    const totalHealed = entries.filter((e) => e.successCount > 0).length;
    const totalFailed = entries.filter((e) => e.successCount === 0).length;

    const html = this.buildHtml({
      generatedAt: new Date().toISOString(),
      totalEntries: entries.length,
      totalHealed,
      totalFailed,
      rows,
    });

    const dir = path.dirname(outputPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    fs.writeFileSync(outputPath, html, 'utf-8');
  }

  /**
   * Generate an HTML report from failure contexts (richer data).
   */
  generateFromContexts(contexts: FailureContext[], outputPath: string): void {
    const rows = contexts.map((ctx) => this.contextToRow(ctx));
    const totalHealed = contexts.filter((c) => c.healingResult?.success).length;
    const totalFailed = contexts.filter((c) => !c.healingResult?.success).length;

    const html = this.buildHtml({
      generatedAt: new Date().toISOString(),
      totalEntries: contexts.length,
      totalHealed,
      totalFailed,
      rows,
    });

    const dir = path.dirname(outputPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    fs.writeFileSync(outputPath, html, 'utf-8');
  }

  private historyEntryToRow(entry: HistoryEntry): ReportRow {
    return {
      testFile: 'N/A',
      lineNumber: 0,
      action: 'N/A',
      originalLocator: entry.originalLocator,
      healedLocator: entry.healedLocator,
      strategy: entry.strategy || 'unknown',
      applied: false,
      retryResult: entry.successCount > 0 ? 'pass' : 'fail',
      successCount: entry.successCount,
      failureCount: entry.failureCount,
      timestamp: entry.lastUsed,
    };
  }

  private contextToRow(ctx: FailureContext): ReportRow {
    return {
      testFile: ctx.sourceLocation.filePath,
      lineNumber: ctx.sourceLocation.lineNumber,
      action: ctx.sourceLocation.action,
      originalLocator: ctx.originalLocator,
      healedLocator: ctx.healingResult?.healedLocator || 'N/A',
      strategy: ctx.healingResult?.strategyUsed || 'N/A',
      applied: ctx.healingResult?.patchApplied || false,
      retryResult: ctx.healingResult?.retryResult || 'skipped',
      successCount: ctx.healingResult?.success ? 1 : 0,
      failureCount: ctx.healingResult?.success ? 0 : 1,
      timestamp: ctx.timestamp,
    };
  }

  private buildHtml(data: {
    generatedAt: string;
    totalEntries: number;
    totalHealed: number;
    totalFailed: number;
    rows: ReportRow[];
  }): string {
    const tableRows = data.rows
      .map(
        (row) => `
      <tr class="${row.retryResult === 'pass' ? 'healed' : 'failed'}">
        <td title="${this.escapeHtml(row.testFile)}">${this.escapeHtml(this.shortenPath(row.testFile))}</td>
        <td>${row.lineNumber}</td>
        <td>${this.escapeHtml(row.action)}</td>
        <td><code>${this.escapeHtml(row.originalLocator)}</code></td>
        <td><code>${this.escapeHtml(row.healedLocator)}</code></td>
        <td>${this.escapeHtml(row.strategy)}</td>
        <td>${row.applied ? 'Applied' : 'Skipped'}</td>
        <td class="retry-${row.retryResult}">${row.retryResult}</td>
        <td>${row.successCount}/${row.failureCount}</td>
        <td>${this.formatTimestamp(row.timestamp)}</td>
      </tr>`
      )
      .join('\n');

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Auto-Heal Locators Report</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #f5f5f5; color: #333; padding: 24px; }
    .container { max-width: 1400px; margin: 0 auto; }
    h1 { font-size: 24px; margin-bottom: 8px; color: #1a1a1a; }
    .meta { color: #666; font-size: 13px; margin-bottom: 24px; }
    .summary { display: flex; gap: 16px; margin-bottom: 24px; }
    .card { background: white; border-radius: 8px; padding: 16px 24px; box-shadow: 0 1px 3px rgba(0,0,0,0.1); flex: 1; }
    .card .label { font-size: 12px; text-transform: uppercase; color: #888; letter-spacing: 0.5px; }
    .card .value { font-size: 28px; font-weight: 700; margin-top: 4px; }
    .card.healed .value { color: #16a34a; }
    .card.failed .value { color: #dc2626; }
    .card.total .value { color: #2563eb; }
    table { width: 100%; border-collapse: collapse; background: white; border-radius: 8px; overflow: hidden; box-shadow: 0 1px 3px rgba(0,0,0,0.1); }
    th { background: #1a1a1a; color: white; padding: 12px 16px; text-align: left; font-size: 12px; text-transform: uppercase; letter-spacing: 0.5px; }
    td { padding: 10px 16px; border-bottom: 1px solid #eee; font-size: 13px; vertical-align: top; }
    tr:hover { background: #f9f9f9; }
    tr.healed td:first-child { border-left: 3px solid #16a34a; }
    tr.failed td:first-child { border-left: 3px solid #dc2626; }
    code { background: #f0f0f0; padding: 2px 6px; border-radius: 3px; font-size: 12px; word-break: break-all; }
    .retry-pass { color: #16a34a; font-weight: 600; }
    .retry-fail { color: #dc2626; font-weight: 600; }
    .retry-skipped { color: #888; }
    .footer { margin-top: 24px; text-align: center; color: #888; font-size: 12px; }
  </style>
</head>
<body>
  <div class="container">
    <h1>Auto-Heal Locators Report</h1>
    <p class="meta">Generated: ${this.escapeHtml(data.generatedAt)}</p>

    <div class="summary">
      <div class="card total">
        <div class="label">Total Events</div>
        <div class="value">${data.totalEntries}</div>
      </div>
      <div class="card healed">
        <div class="label">Healed</div>
        <div class="value">${data.totalHealed}</div>
      </div>
      <div class="card failed">
        <div class="label">Failed</div>
        <div class="value">${data.totalFailed}</div>
      </div>
    </div>

    <table>
      <thead>
        <tr>
          <th>Test File</th>
          <th>Line</th>
          <th>Action</th>
          <th>Original Locator</th>
          <th>Healed Locator</th>
          <th>Strategy</th>
          <th>Applied</th>
          <th>Retry</th>
          <th>Success/Fail</th>
          <th>Timestamp</th>
        </tr>
      </thead>
      <tbody>
        ${tableRows}
      </tbody>
    </table>

    <p class="footer">auto-heal-locators v0.1.0 — Phase 1</p>
  </div>
</body>
</html>`;
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  private shortenPath(filePath: string): string {
    const parts = filePath.split('/');
    if (parts.length <= 3) return filePath;
    return '.../' + parts.slice(-3).join('/');
  }

  private formatTimestamp(ts: string): string {
    try {
      const d = new Date(ts);
      return d.toLocaleString();
    } catch {
      return ts;
    }
  }
}

interface ReportRow {
  testFile: string;
  lineNumber: number;
  action: string;
  originalLocator: string;
  healedLocator: string;
  strategy: string;
  applied: boolean;
  retryResult: 'pass' | 'fail' | 'skipped';
  successCount: number;
  failureCount: number;
  timestamp: string;
}
