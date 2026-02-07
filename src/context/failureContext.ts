/**
 * failureContext.ts
 *
 * Captures the full context of a locator failure for downstream processing
 * by the healing engine, history store, and reporters.
 */

import { ClassificationResult } from '../engine/failureClassifier';

/**
 * Snapshot of the DOM at the time of failure.
 * Kept lightweight — full HTML is stored only when needed.
 */
export interface DomSnapshot {
  /** Full page HTML at time of failure (truncated if > 500KB) */
  html: string;
  /** Page URL when failure occurred */
  url: string;
  /** Page title when failure occurred */
  title: string;
  /** Timestamp of snapshot capture */
  capturedAt: string;
}

/**
 * Information about where in the test source the failure occurred.
 */
export interface SourceLocation {
  /** Absolute path to the test file */
  filePath: string;
  /** Line number in the test file (1-based) */
  lineNumber: number;
  /** Column number in the test file (1-based, if available) */
  columnNumber?: number;
  /** The action that failed (e.g., 'click', 'fill', 'hover') */
  action: string;
}

/**
 * A healed locator candidate with metadata.
 */
export interface HealedCandidate {
  /** The alternative locator string */
  locator: string;
  /** The strategy that generated this candidate (e.g., 'css-id', 'text-content') */
  strategy: string;
  /** Similarity score to the original locator (0-1) */
  similarityScore: number;
  /** Number of past successes from history */
  pastSuccessCount: number;
  /** Whether this candidate was verified (resolved + retried) */
  verified: boolean;
}

/**
 * Result of a healing attempt.
 */
export interface HealingResult {
  /** Whether healing was successful */
  success: boolean;
  /** The healed locator that worked (if success=true) */
  healedLocator?: string;
  /** The strategy used for the successful heal */
  strategyUsed?: string;
  /** All candidates that were tried */
  candidates: HealedCandidate[];
  /** Whether the patch was auto-applied to the test file */
  patchApplied: boolean;
  /** Path to the .diff file (if generated) */
  diffPath?: string;
  /** Result of retry verification */
  retryResult?: 'pass' | 'fail' | 'skipped';
  /** Duration of the healing attempt in ms */
  durationMs: number;
}

/**
 * Complete context for a single locator failure event.
 * This is the primary data structure passed through the healing pipeline.
 */
export interface FailureContext {
  /** Unique identifier for this failure event */
  id: string;
  /** The original locator that failed */
  originalLocator: string;
  /** Classification of the failure */
  classification: ClassificationResult;
  /** DOM snapshot at time of failure */
  domSnapshot: DomSnapshot;
  /** Source location of the failure in the test file */
  sourceLocation: SourceLocation;
  /** Timestamp when the failure occurred */
  timestamp: string;
  /** Healing result (populated after healing attempt) */
  healingResult?: HealingResult;
}

/**
 * Generates a unique failure ID based on timestamp and random suffix.
 */
export function generateFailureId(): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).substring(2, 8);
  return `heal-${ts}-${rand}`;
}

/**
 * Generates a DOM fingerprint from the snapshot HTML.
 * Used for matching against history entries.
 * Simple hash based on key structural elements.
 */
export function generateDomFingerprint(html: string): string {
  // Simple hash: count of key element types + structure signature
  const tagCounts: Record<string, number> = {};
  const tagRegex = /<(\w+)[\s>]/g;
  let match: RegExpExecArray | null;

  while ((match = tagRegex.exec(html)) !== null) {
    const tag = match[1].toLowerCase();
    tagCounts[tag] = (tagCounts[tag] || 0) + 1;
  }

  // Create a deterministic fingerprint string
  const sorted = Object.entries(tagCounts)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([tag, count]) => `${tag}:${count}`)
    .join('|');

  // Simple hash function
  let hash = 0;
  for (let i = 0; i < sorted.length; i++) {
    const char = sorted.charCodeAt(i);
    hash = ((hash << 5) - hash + char) | 0;
  }

  return `dom-${Math.abs(hash).toString(16)}`;
}

/**
 * Creates a FailureContext from raw inputs.
 */
export function createFailureContext(
  originalLocator: string,
  classification: ClassificationResult,
  domSnapshot: DomSnapshot,
  sourceLocation: SourceLocation
): FailureContext {
  return {
    id: generateFailureId(),
    originalLocator,
    classification,
    domSnapshot,
    sourceLocation,
    timestamp: new Date().toISOString(),
  };
}

/**
 * Max HTML size for DOM snapshots (500KB).
 */
const MAX_SNAPSHOT_SIZE = 500 * 1024;

/**
 * Truncates HTML if it exceeds the max snapshot size.
 */
export function truncateHtml(html: string): string {
  if (html.length <= MAX_SNAPSHOT_SIZE) {
    return html;
  }
  return html.substring(0, MAX_SNAPSHOT_SIZE) + '\n<!-- truncated -->';
}
