/**
 * featureExtractor.ts
 *
 * Extracts numerical features from healing candidates for the ML model.
 * Converts DOM nodes, scores, and history data into a feature vector
 * that the model can learn from.
 */

import { DomNode, NodePath } from '../scoring/nodeModel';
import { HistoryEntry } from '../history/historyStore';

/**
 * Feature vector for a single healing candidate.
 * Each field is a normalized number (0-1) that the model uses for ranking.
 */
export interface CandidateFeatures {
  /** LCS path distance score (from scoring engine) */
  pathScore: number;
  /** Node-level heuristic score */
  nodeScore: number;
  /** Combined score from scoring engine */
  combinedScore: number;
  /** Does the candidate have the same tag as original? (0 or 1) */
  sameTag: number;
  /** Does the candidate have an ID? (0 or 1) */
  hasId: number;
  /** Does the candidate have data-testid? (0 or 1) */
  hasTestId: number;
  /** Does the candidate have a role? (0 or 1) */
  hasRole: number;
  /** Class overlap ratio with original (0-1) */
  classOverlap: number;
  /** Attribute overlap ratio with original (0-1) */
  attrOverlap: number;
  /** Text similarity with original (0-1) */
  textSimilarity: number;
  /** Depth difference (normalized) */
  depthDifference: number;
  /** Sibling index difference (normalized) */
  indexDifference: number;
  /** Historical success rate for this locator pair (0-1) */
  historySuccessRate: number;
  /** Historical usage count (normalized 0-1) */
  historyUsageCount: number;
  /** Detail level of the selector (1-6, normalized) */
  detailLevel: number;
  /** Whether this is a CSS or XPath selector (0=CSS, 1=XPath) */
  isXPath: number;
}

/**
 * Extract features from a candidate for model input.
 */
export function extractFeatures(
  originalPath: NodePath,
  candidatePath: NodePath,
  pathScore: number,
  nodeScore: number,
  combinedScore: number,
  detailLevel: number,
  selectorType: 'css' | 'xpath',
  historyEntry?: HistoryEntry
): CandidateFeatures {
  const origNode = originalPath.length > 0 ? originalPath[0] : null;
  const candNode = candidatePath.length > 0 ? candidatePath[0] : null;

  return {
    pathScore,
    nodeScore,
    combinedScore,
    sameTag: origNode && candNode && origNode.tag === candNode.tag ? 1 : 0,
    hasId: candNode && candNode.id ? 1 : 0,
    hasTestId: candNode && (candNode.attributes['data-testid'] || candNode.attributes['data-test']) ? 1 : 0,
    hasRole: candNode && candNode.attributes['role'] ? 1 : 0,
    classOverlap: computeClassOverlap(origNode, candNode),
    attrOverlap: computeAttrOverlap(origNode, candNode),
    textSimilarity: computeTextSim(origNode, candNode),
    depthDifference: normalizeDepthDiff(originalPath.length, candidatePath.length),
    indexDifference: normalizeIndexDiff(origNode, candNode),
    historySuccessRate: computeHistoryRate(historyEntry),
    historyUsageCount: computeHistoryUsage(historyEntry),
    detailLevel: detailLevel / 6, // Normalize to 0-1
    isXPath: selectorType === 'xpath' ? 1 : 0,
  };
}

function computeClassOverlap(a: DomNode | null, b: DomNode | null): number {
  if (!a || !b) return 0;
  if (a.classes.length === 0 && b.classes.length === 0) return 0.5;
  if (a.classes.length === 0 || b.classes.length === 0) return 0;

  const setA = new Set(a.classes);
  const setB = new Set(b.classes);
  let inter = 0;
  for (const c of setA) if (setB.has(c)) inter++;
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

function computeAttrOverlap(a: DomNode | null, b: DomNode | null): number {
  if (!a || !b) return 0;
  const keysA = Object.keys(a.attributes);
  const keysB = Object.keys(b.attributes);
  if (keysA.length === 0 && keysB.length === 0) return 0.5;
  if (keysA.length === 0 || keysB.length === 0) return 0;

  const setA = new Set(keysA);
  let inter = 0;
  for (const k of keysB) if (setA.has(k)) inter++;
  const union = setA.size + keysB.length - inter;
  return union > 0 ? inter / union : 0;
}

function computeTextSim(a: DomNode | null, b: DomNode | null): number {
  if (!a || !b) return 0;
  if (!a.innerText && !b.innerText) return 0.5;
  if (!a.innerText || !b.innerText) return 0;
  if (a.innerText === b.innerText) return 1.0;

  // Simple overlap
  const wordsA = new Set(a.innerText.toLowerCase().split(/\s+/));
  const wordsB = new Set(b.innerText.toLowerCase().split(/\s+/));
  let inter = 0;
  for (const w of wordsA) if (wordsB.has(w)) inter++;
  const union = wordsA.size + wordsB.size - inter;
  return union > 0 ? inter / union : 0;
}

function normalizeDepthDiff(depthA: number, depthB: number): number {
  const diff = Math.abs(depthA - depthB);
  return Math.max(0, 1 - diff * 0.1); // Each level difference reduces by 0.1
}

function normalizeIndexDiff(a: DomNode | null, b: DomNode | null): number {
  if (!a || !b) return 0;
  const diff = Math.abs(a.index - b.index);
  return Math.max(0, 1 - diff * 0.2);
}

function computeHistoryRate(entry?: HistoryEntry): number {
  if (!entry) return 0;
  const total = entry.successCount + entry.failureCount;
  return total > 0 ? entry.successCount / total : 0;
}

function computeHistoryUsage(entry?: HistoryEntry): number {
  if (!entry) return 0;
  const total = entry.successCount + entry.failureCount;
  // Normalize: 10+ uses = max
  return Math.min(1, total / 10);
}

/**
 * Convert features to a number array for model input.
 */
export function featuresToArray(f: CandidateFeatures): number[] {
  return [
    f.pathScore,
    f.nodeScore,
    f.combinedScore,
    f.sameTag,
    f.hasId,
    f.hasTestId,
    f.hasRole,
    f.classOverlap,
    f.attrOverlap,
    f.textSimilarity,
    f.depthDifference,
    f.indexDifference,
    f.historySuccessRate,
    f.historyUsageCount,
    f.detailLevel,
    f.isXPath,
  ];
}

/**
 * Feature names in order (for debugging and explainability).
 */
export const FEATURE_NAMES: string[] = [
  'pathScore',
  'nodeScore',
  'combinedScore',
  'sameTag',
  'hasId',
  'hasTestId',
  'hasRole',
  'classOverlap',
  'attrOverlap',
  'textSimilarity',
  'depthDifference',
  'indexDifference',
  'historySuccessRate',
  'historyUsageCount',
  'detailLevel',
  'isXPath',
];
