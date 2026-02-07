/**
 * scoringEngine.ts
 *
 * Healenium-style scoring engine that:
 *  1. Captures element snapshots (node paths)
 *  2. On failure, compares the stored path against the new DOM
 *  3. Scores all candidate elements using LCS + heuristic node distance
 *  4. Returns ranked candidates above the score cap
 *
 * Mirrors Healenium's 6-level detail cascade for selector generation.
 */

import type { Page } from 'playwright';
import { DomNode, NodePath, ElementSnapshot, CAPTURE_NODE_PATH_JS, generateSnapshotUid } from './nodeModel';
import { lcsPathDistance, nodeDistance } from './lcsDistance';

/**
 * A scored candidate from the scoring engine.
 */
export interface ScoredCandidate {
  /** Generated CSS/XPath selector */
  selector: string;
  /** Selector type */
  selectorType: 'css' | 'xpath';
  /** The detail level that produced this selector (1-6) */
  detailLevel: number;
  /** LCS path distance score (0-1) */
  pathScore: number;
  /** Node-level heuristic score (0-1) */
  nodeScore: number;
  /** Combined final score (0-1) */
  finalScore: number;
  /** The node path of the matched element */
  nodePath: NodePath;
}

/**
 * Configuration for the scoring engine.
 */
export interface ScoringConfig {
  /** Minimum score to consider a candidate (Healenium default: 0.6) */
  scoreCap: number;
  /** Maximum number of candidates to return */
  recoveryTries: number;
  /** Whether to highlight healed elements in the browser */
  backlightHealing: boolean;
}

const DEFAULT_SCORING_CONFIG: ScoringConfig = {
  scoreCap: 0.6,
  recoveryTries: 3,
  backlightHealing: false,
};

/**
 * The ScoringEngine performs Healenium-style element matching.
 */
export class ScoringEngine {
  private readonly config: ScoringConfig;

  constructor(config?: Partial<ScoringConfig>) {
    this.config = { ...DEFAULT_SCORING_CONFIG, ...config };
  }

  /**
   * Capture a node path for an element found by the given selector.
   * Call this when a locator SUCCEEDS to store the snapshot.
   */
  async captureSnapshot(
    page: Page,
    selector: string,
    locatorType: string,
    command: string,
    testFile: string,
    testMethod: string
  ): Promise<ElementSnapshot | null> {
    try {
      const element = await page.$(selector);
      if (!element) return null;

      const nodePath: NodePath = await element.evaluate(
        new Function('element', CAPTURE_NODE_PATH_JS.replace('(element) =>', 'return ((element) =>').concat(')(element)')) as any
      );

      return {
        uid: generateSnapshotUid(),
        url: page.url(),
        locator: selector,
        locatorType,
        command,
        nodePath,
        testFile,
        testMethod,
        createdAt: new Date().toISOString(),
        enableHealing: true,
      };
    } catch {
      return null;
    }
  }

  /**
   * Find the best matching elements in the current DOM for a stored snapshot.
   *
   * Algorithm:
   *  1. Get all elements in the page
   *  2. Capture their node paths
   *  3. Compare each against the stored snapshot's path using LCS distance
   *  4. Score and rank
   *  5. Generate selectors at progressive detail levels
   */
  async findBestMatches(
    page: Page,
    snapshot: ElementSnapshot
  ): Promise<ScoredCandidate[]> {
    const originalPath = snapshot.nodePath;
    if (!originalPath || originalPath.length === 0) return [];

    // Get candidate elements from the page
    const candidatePaths = await this.getAllElementPaths(page, originalPath[0].tag);

    // Score each candidate
    const scored: ScoredCandidate[] = [];

    for (const candidatePath of candidatePaths) {
      const pathScore = lcsPathDistance(originalPath, candidatePath);
      const nodeScore = originalPath.length > 0 && candidatePath.length > 0
        ? nodeDistance(originalPath[0], candidatePath[0])
        : 0;

      // Combined score: weighted average (path structure 60%, node attributes 40%)
      const finalScore = pathScore * 0.6 + nodeScore * 0.4;

      if (finalScore >= this.config.scoreCap) {
        // Generate selectors at progressive detail levels
        const selectors = this.generateSelectorsAtLevels(candidatePath[0]);

        for (const sel of selectors) {
          scored.push({
            ...sel,
            pathScore,
            nodeScore,
            finalScore,
            nodePath: candidatePath,
          });
        }
      }
    }

    // Sort by finalScore descending, deduplicate by selector
    scored.sort((a, b) => b.finalScore - a.finalScore);

    const seen = new Set<string>();
    const unique: ScoredCandidate[] = [];
    for (const s of scored) {
      if (!seen.has(s.selector)) {
        seen.add(s.selector);
        unique.push(s);
      }
    }

    return unique.slice(0, this.config.recoveryTries);
  }

  /**
   * Get node paths for all elements matching a given tag in the page.
   * Limited to prevent performance issues.
   */
  private async getAllElementPaths(page: Page, targetTag: string): Promise<NodePath[]> {
    try {
      return await page.evaluate((tag: string) => {
        const MAX_ELEMENTS = 100;
        const elements = document.querySelectorAll(tag);
        const paths: any[][] = [];

        for (let e = 0; e < Math.min(elements.length, MAX_ELEMENTS); e++) {
          const path: any[] = [];
          let current: Element | null = elements[e];

          while (current && current !== document.documentElement) {
            let index = 0;
            let sibling = current.previousElementSibling;
            while (sibling) {
              if (sibling.tagName === current.tagName) index++;
              sibling = sibling.previousElementSibling;
            }

            const attributes: Record<string, string> = {};
            for (const attr of Array.from(current.attributes)) {
              if (!['id', 'class'].includes(attr.name)) {
                attributes[attr.name] = attr.value;
              }
            }

            let innerText = '';
            for (const child of Array.from(current.childNodes)) {
              if (child.nodeType === 3) { // TEXT_NODE
                innerText += child.textContent || '';
              }
            }

            path.push({
              tag: current.tagName.toLowerCase(),
              id: current.id || '',
              index: index,
              classes: Array.from(current.classList),
              innerText: innerText.trim().substring(0, 200),
              attributes: attributes,
            });

            current = current.parentElement;
          }

          paths.push(path);
        }

        return paths;
      }, targetTag);
    } catch {
      return [];
    }
  }

  /**
   * Generate selectors at Healenium's 6 detail levels.
   *
   * Level 1: TAG + ID
   * Level 2: TAG + CLASS
   * Level 3: PARENT + TAG + ID + CLASS
   * Level 4: PARENT + TAG + CLASS + POSITION
   * Level 5: PARENT + TAG + ID + CLASS + ATTRIBUTES
   * Level 6: Full XPath
   */
  private generateSelectorsAtLevels(
    node: DomNode,
    parentNode?: DomNode
  ): Array<{ selector: string; selectorType: 'css' | 'xpath'; detailLevel: number }> {
    const selectors: Array<{ selector: string; selectorType: 'css' | 'xpath'; detailLevel: number }> = [];

    // Level 1: TAG + ID
    if (node.id) {
      selectors.push({
        selector: `${node.tag}#${cssEscape(node.id)}`,
        selectorType: 'css',
        detailLevel: 1,
      });
    }

    // Level 2: TAG + CLASS
    if (node.classes.length > 0) {
      const classSelector = node.classes.map((c) => `.${cssEscape(c)}`).join('');
      selectors.push({
        selector: `${node.tag}${classSelector}`,
        selectorType: 'css',
        detailLevel: 2,
      });
    }

    // Level 3: TAG + data-testid / role / name
    for (const attr of ['data-testid', 'data-test', 'data-cy', 'role', 'name']) {
      if (node.attributes[attr]) {
        selectors.push({
          selector: `${node.tag}[${attr}="${cssEscape(node.attributes[attr])}"]`,
          selectorType: 'css',
          detailLevel: 3,
        });
      }
    }

    // Level 4: TAG + CLASS + nth-of-type
    if (node.classes.length > 0) {
      const classSelector = node.classes.map((c) => `.${cssEscape(c)}`).join('');
      selectors.push({
        selector: `${node.tag}${classSelector}:nth-of-type(${node.index + 1})`,
        selectorType: 'css',
        detailLevel: 4,
      });
    }

    // Level 5: TAG + all stable attributes
    const stableAttrs = ['aria-label', 'placeholder', 'type', 'href', 'title', 'value'];
    for (const attr of stableAttrs) {
      if (node.attributes[attr]) {
        selectors.push({
          selector: `${node.tag}[${attr}="${cssEscape(node.attributes[attr])}"]`,
          selectorType: 'css',
          detailLevel: 5,
        });
      }
    }

    // Level 6: Full XPath (tag + position based)
    selectors.push({
      selector: `//${node.tag}[${node.index + 1}]`,
      selectorType: 'xpath',
      detailLevel: 6,
    });

    return selectors;
  }
}

/**
 * Simple CSS escape for selector values.
 */
function cssEscape(str: string): string {
  return str.replace(/([!"#$%&'()*+,./:;<=>?@[\\\]^`{|}~])/g, '\\$1');
}
