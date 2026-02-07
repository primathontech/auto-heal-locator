/**
 * lcsDistance.ts
 *
 * Implements the LCS (Longest Common Subsequence) path distance algorithm
 * used by Healenium for comparing DOM element paths.
 *
 * Also implements heuristic node distance for fine-grained attribute comparison.
 */

import { DomNode, NodePath } from './nodeModel';

// ─── LCS Path Distance ──────────────────────────────────────────────

/**
 * Compute the LCS (Longest Common Subsequence) distance between two node paths.
 * Returns a similarity score from 0.0 (no match) to 1.0 (identical paths).
 *
 * This mirrors Healenium's LCSPathDistance algorithm:
 * 1. Compare node paths element by element
 * 2. Use LCS to find the longest matching subsequence
 * 3. Normalize by the longer path length
 */
export function lcsPathDistance(pathA: NodePath, pathB: NodePath): number {
  const m = pathA.length;
  const n = pathB.length;

  if (m === 0 || n === 0) return 0;

  // Build LCS matrix using node similarity as the match criterion
  const dp: number[][] = Array.from({ length: m + 1 }, () =>
    new Array(n + 1).fill(0)
  );

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const sim = nodeDistance(pathA[i - 1], pathB[j - 1]);
      if (sim >= 0.5) {
        // Nodes are "similar enough" to count as a match
        dp[i][j] = dp[i - 1][j - 1] + sim;
      } else {
        dp[i][j] = Math.max(dp[i - 1][j], dp[i][j - 1]);
      }
    }
  }

  // Normalize by the longer path
  const maxLen = Math.max(m, n);
  return dp[m][n] / maxLen;
}

// ─── Heuristic Node Distance ─────────────────────────────────────────

/**
 * Attribute weights for scoring individual node similarity.
 * Higher weight = more important for matching.
 *
 * Mirrors Healenium's attribute weighting approach.
 */
const ATTRIBUTE_WEIGHTS: Record<string, number> = {
  tag: 0.25,       // Tag name is fundamental
  id: 0.25,        // IDs are strong identifiers
  classes: 0.15,   // Classes change more often
  innerText: 0.10, // Text can be volatile
  attributes: 0.15,// Custom attributes (data-testid, role, etc.)
  index: 0.10,     // Sibling position
};

/**
 * Compute similarity between two individual DOM nodes.
 * Returns a weighted score from 0.0 to 1.0.
 *
 * This is Healenium's HeuristicNodeDistance equivalent.
 */
export function nodeDistance(a: DomNode, b: DomNode): number {
  let score = 0;
  let totalWeight = 0;

  // 1. Tag comparison (exact match)
  const tagWeight = ATTRIBUTE_WEIGHTS.tag;
  totalWeight += tagWeight;
  if (a.tag === b.tag) {
    score += tagWeight;
  } else {
    // Different tags = very unlikely to be the same element
    return 0;
  }

  // 2. ID comparison
  const idWeight = ATTRIBUTE_WEIGHTS.id;
  totalWeight += idWeight;
  if (a.id && b.id) {
    score += idWeight * stringSimilarity(a.id, b.id);
  } else if (!a.id && !b.id) {
    score += idWeight * 0.5; // Both missing = neutral
  }

  // 3. Classes comparison (Jaccard similarity)
  const classWeight = ATTRIBUTE_WEIGHTS.classes;
  totalWeight += classWeight;
  score += classWeight * jaccardSimilarity(a.classes, b.classes);

  // 4. Inner text comparison (LCS on strings)
  const textWeight = ATTRIBUTE_WEIGHTS.innerText;
  totalWeight += textWeight;
  if (a.innerText && b.innerText) {
    score += textWeight * stringSimilarity(a.innerText, b.innerText);
  } else if (!a.innerText && !b.innerText) {
    score += textWeight * 0.5;
  }

  // 5. Attributes comparison (key overlap + value similarity)
  const attrWeight = ATTRIBUTE_WEIGHTS.attributes;
  totalWeight += attrWeight;
  score += attrWeight * attributesSimilarity(a.attributes, b.attributes);

  // 6. Index comparison
  const indexWeight = ATTRIBUTE_WEIGHTS.index;
  totalWeight += indexWeight;
  if (a.index === b.index) {
    score += indexWeight;
  } else {
    // Partial credit for nearby indices
    const diff = Math.abs(a.index - b.index);
    score += indexWeight * Math.max(0, 1 - diff * 0.3);
  }

  return totalWeight > 0 ? score / totalWeight : 0;
}

// ─── String Similarity (LCS-based) ──────────────────────────────────

/**
 * Compute string similarity using LCS normalized by the longer string.
 * Returns 0.0 to 1.0.
 */
export function stringSimilarity(a: string, b: string): number {
  if (a === b) return 1.0;
  if (!a || !b) return 0;

  const m = a.length;
  const n = b.length;
  const maxLen = Math.max(m, n);

  // For very long strings, use a simpler comparison
  if (maxLen > 500) {
    return a.includes(b) || b.includes(a) ? 0.7 : 0.1;
  }

  const lcs = lcsStringLength(a, b);
  return lcs / maxLen;
}

/**
 * Compute the length of the LCS of two strings.
 * Space-optimized: uses two rows instead of full matrix.
 */
function lcsStringLength(a: string, b: string): number {
  const m = a.length;
  const n = b.length;

  let prev = new Array(n + 1).fill(0);
  let curr = new Array(n + 1).fill(0);

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (a[i - 1] === b[j - 1]) {
        curr[j] = prev[j - 1] + 1;
      } else {
        curr[j] = Math.max(prev[j], curr[j - 1]);
      }
    }
    [prev, curr] = [curr, prev];
    curr.fill(0);
  }

  return prev[n];
}

// ─── Jaccard Similarity ──────────────────────────────────────────────

/**
 * Jaccard similarity between two arrays (treated as sets).
 * |A ∩ B| / |A ∪ B|
 */
export function jaccardSimilarity(a: string[], b: string[]): number {
  if (a.length === 0 && b.length === 0) return 0.5; // Both empty = neutral
  if (a.length === 0 || b.length === 0) return 0;

  const setA = new Set(a);
  const setB = new Set(b);

  let intersection = 0;
  for (const item of setA) {
    if (setB.has(item)) intersection++;
  }

  const union = setA.size + setB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

// ─── Attributes Similarity ───────────────────────────────────────────

/**
 * Compare two attribute maps.
 * Considers key overlap and value similarity for matching keys.
 */
function attributesSimilarity(
  a: Record<string, string>,
  b: Record<string, string>
): number {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);

  if (keysA.length === 0 && keysB.length === 0) return 0.5;
  if (keysA.length === 0 || keysB.length === 0) return 0;

  const allKeys = new Set([...keysA, ...keysB]);
  let totalSim = 0;

  // Prioritize data-testid, role, aria-label
  const HIGH_VALUE_ATTRS = ['data-testid', 'data-test', 'data-cy', 'role', 'aria-label', 'name', 'type', 'href'];

  for (const key of allKeys) {
    const valA = a[key];
    const valB = b[key];
    const isHighValue = HIGH_VALUE_ATTRS.includes(key);
    const weight = isHighValue ? 2 : 1;

    if (valA !== undefined && valB !== undefined) {
      totalSim += weight * stringSimilarity(valA, valB);
    }
    // Missing on one side = 0 contribution
  }

  const maxPossible = Array.from(allKeys).reduce((sum, key) => {
    return sum + (HIGH_VALUE_ATTRS.includes(key) ? 2 : 1);
  }, 0);

  return maxPossible > 0 ? totalSim / maxPossible : 0;
}
