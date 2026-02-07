/**
 * healingEngine.ts
 *
 * Core healing engine that orchestrates:
 *  1. Candidate caching (skip DOM scan if cached)
 *  2. Snapshot-based comparison (compare against stored fingerprint)
 *  3. Candidate generation via strategies (with action-aware filtering)
 *  4. Scoring engine ranking (Healenium-style LCS + heuristic)
 *  5. ML model re-ranking (logistic regression)
 *  6. Candidate verification (resolve + retry)
 *  7. History-based ranking
 *  8. Negative feedback loop (track post-healing outcomes)
 */

import type { Page } from 'playwright';
import {
  LocatorStrategy,
  LocatorCandidate,
  getDefaultStrategies,
  computeSimilarity,
} from './locatorStrategies';
import {
  FailureContext,
  HealingResult,
  HealedCandidate,
  generateDomFingerprint,
} from '../context/failureContext';
import { HistoryStore, HistoryEntry } from '../history/historyStore';
import { ScoringEngine, ScoredCandidate } from '../scoring/scoringEngine';
import { HealingMLModel } from '../ml/mlModel';
import { extractFeatures, CandidateFeatures } from '../ml/featureExtractor';
import { ElementSnapshotStore, ElementFingerprint } from '../snapshot/elementSnapshot';
import { CandidateCache } from '../cache/candidateCache';
import { NodePath } from '../scoring/nodeModel';

/**
 * Action types that can be healed.
 */
export type HealableAction =
  | 'click'
  | 'fill'
  | 'type'
  | 'hover'
  | 'check'
  | 'uncheck'
  | 'focus'
  | 'press'
  | 'selectOption';

/**
 * Configuration for the healing engine.
 */
export interface HealingEngineConfig {
  /** Maximum candidates to try before giving up */
  maxCandidates: number;
  /** Timeout (ms) for verifying a candidate locator */
  verifyTimeout: number;
  /** Whether to record results in the history store */
  recordHistory: boolean;
  /** Minimum confidence threshold for candidates */
  minConfidence: number;
  /** Enable scoring engine (Healenium-style) */
  useScoringEngine: boolean;
  /** Enable ML re-ranking */
  useMLModel: boolean;
  /** Enable snapshot comparison */
  useSnapshots: boolean;
  /** Enable candidate caching */
  useCaching: boolean;
  /** Path to the ML model file */
  modelPath: string;
  /** Path to the snapshots file */
  snapshotPath: string;
}

const DEFAULT_ENGINE_CONFIG: HealingEngineConfig = {
  maxCandidates: 10,
  verifyTimeout: 3000,
  recordHistory: true,
  minConfidence: 0.3,
  useScoringEngine: true,
  useMLModel: true,
  useSnapshots: true,
  useCaching: true,
  modelPath: '',
  snapshotPath: '',
};

/**
 * The HealingEngine coordinates locator healing.
 */
export class HealingEngine {
  private readonly strategies: LocatorStrategy[];
  private readonly historyStore: HistoryStore;
  private readonly config: HealingEngineConfig;
  private readonly scoringEngine: ScoringEngine;
  private mlModel: HealingMLModel | null = null;
  private snapshotStore: ElementSnapshotStore | null = null;
  private candidateCache: CandidateCache;

  /** Track healing outcomes for negative feedback */
  private healingOutcomes: Map<string, { selector: string; healedSelector: string; action: string; timestamp: number }> = new Map();

  constructor(
    historyStore: HistoryStore,
    strategies?: LocatorStrategy[],
    config?: Partial<HealingEngineConfig>
  ) {
    this.strategies = strategies ?? getDefaultStrategies();
    this.historyStore = historyStore;
    this.config = { ...DEFAULT_ENGINE_CONFIG, ...config };
    this.scoringEngine = new ScoringEngine();
    this.candidateCache = new CandidateCache();

    // Initialize ML model if path provided
    if (this.config.useMLModel && this.config.modelPath) {
      try {
        this.mlModel = new HealingMLModel(this.config.modelPath);
      } catch {
        // ML model is optional
      }
    }

    // Initialize snapshot store if path provided
    if (this.config.useSnapshots && this.config.snapshotPath) {
      try {
        this.snapshotStore = new ElementSnapshotStore(this.config.snapshotPath);
      } catch {
        // Snapshots are optional
      }
    }
  }

  /**
   * Get the snapshot store (for external use by adapter).
   */
  getSnapshotStore(): ElementSnapshotStore | null {
    return this.snapshotStore;
  }

  /**
   * Get the ML model (for external use by adapter/dashboard).
   */
  getMLModel(): HealingMLModel | null {
    return this.mlModel;
  }

  /**
   * Report a post-healing outcome.
   * Called by the adapter after the healed action succeeds or fails.
   */
  reportOutcome(originalSelector: string, healedSelector: string, success: boolean): void {
    if (!this.config.recordHistory) return;

    // Update history with negative feedback
    if (!success) {
      this.historyStore.recordFailure(
        originalSelector,
        healedSelector,
        'post-heal-failure'
      );
    }

    // Train ML model on the outcome
    if (this.mlModel) {
      // Build minimal features for training
      const features: CandidateFeatures = {
        pathScore: success ? 0.8 : 0.2,
        nodeScore: success ? 0.8 : 0.2,
        combinedScore: success ? 0.8 : 0.2,
        sameTag: 0.5,
        hasId: healedSelector.includes('#') ? 1 : 0,
        hasTestId: healedSelector.includes('data-testid') ? 1 : 0,
        hasRole: healedSelector.includes('role=') ? 1 : 0,
        classOverlap: 0.5,
        attrOverlap: 0.5,
        textSimilarity: 0.5,
        depthDifference: 0.5,
        indexDifference: 0.5,
        historySuccessRate: success ? 0.8 : 0.2,
        historyUsageCount: 0.3,
        detailLevel: 0.3,
        isXPath: healedSelector.startsWith('//') ? 1 : 0,
      };
      this.mlModel.trainOnExample(features, success);
    }
  }

  /**
   * Attempt to heal a failed locator.
   *
   * Steps:
   *  1. Check candidate cache
   *  2. Check history for past successful heals of this locator
   *  3. Generate candidates from all strategies (action-aware)
   *  4. Score with scoring engine if snapshot available
   *  5. Re-rank with ML model
   *  6. Verify each candidate (resolve + retry)
   *  7. Return the first verified candidate
   */
  async heal(ctx: FailureContext, page: Page, action?: HealableAction): Promise<HealingResult> {
    const startTime = Date.now();
    const allCandidates: HealedCandidate[] = [];
    const domFingerprint = generateDomFingerprint(ctx.domSnapshot.html);
    const pageUrl = ctx.domSnapshot.url;

    // 1. Check candidate cache
    if (this.config.useCaching) {
      const cached = this.candidateCache.get(pageUrl, domFingerprint);
      if (cached) {
        // Filter cached candidates by action if applicable
        const filtered = action ? this.filterByAction(cached, action) : cached;
        if (filtered.length > 0) {
          // Verify cached candidates directly
          for (const c of filtered.slice(0, this.config.maxCandidates)) {
            const candidate: HealedCandidate = {
              locator: c.locator,
              strategy: c.strategy + '-cached',
              similarityScore: c.confidence,
              pastSuccessCount: 0,
              verified: false,
            };
            const verified = await this.verifyCandidate(page, candidate, action);
            allCandidates.push(verified);

            if (verified.verified) {
              const retryResult = await this.retryVerification(page, candidate.locator);
              if (retryResult === 'pass') {
                if (this.config.recordHistory) {
                  this.historyStore.recordSuccess(ctx.originalLocator, candidate.locator, domFingerprint, candidate.strategy);
                }
                return {
                  success: true,
                  healedLocator: candidate.locator,
                  strategyUsed: candidate.strategy,
                  candidates: allCandidates,
                  patchApplied: false,
                  retryResult: 'pass',
                  durationMs: Date.now() - startTime,
                };
              }
            }
          }
        }
      }
    }

    // 2. Check history for past heals of this locator
    const historyEntries = this.historyStore.lookup(ctx.originalLocator);
    const historyCandidates = this.buildHistoryCandidates(historyEntries);

    // 3. Generate candidates from strategies (action-aware)
    const strategyCandidates = await this.generateCandidates(
      page,
      ctx.originalLocator,
      ctx.domSnapshot.html,
      action
    );

    // 3b. Cache the raw candidates for future use
    if (this.config.useCaching && strategyCandidates.length > 0) {
      this.candidateCache.set(
        pageUrl,
        domFingerprint,
        strategyCandidates.map(c => ({ locator: c.locator, strategy: c.strategy, confidence: c.similarityScore }))
      );
    }

    // 4. Score with scoring engine if we have a stored snapshot
    let scoringCandidates: HealedCandidate[] = [];
    if (this.config.useScoringEngine && this.snapshotStore) {
      const storedFingerprint = this.snapshotStore.get(ctx.originalLocator);
      if (storedFingerprint) {
        scoringCandidates = await this.generateSnapshotBasedCandidates(
          page,
          storedFingerprint,
          ctx.originalLocator
        );
      }
    }

    // 5. Merge all candidate sources and deduplicate
    const merged = this.mergeAndRank(
      ctx.originalLocator,
      historyCandidates,
      [...strategyCandidates, ...scoringCandidates]
    );

    // 6. ML re-ranking if model is ready
    let finalCandidates = merged;
    if (this.config.useMLModel && this.mlModel && this.mlModel.isReady) {
      const toRerank = merged.map((c, idx) => ({
        id: String(idx),
        features: this.buildFeaturesForCandidate(c, historyEntries),
        originalScore: c.similarityScore + c.pastSuccessCount * 0.1,
      }));

      const reranked = this.mlModel.rerank(toRerank);

      finalCandidates = reranked.map(r => merged[parseInt(r.id, 10)]);
    }

    // 7. Verify candidates (up to maxCandidates)
    const toTry = finalCandidates.slice(0, this.config.maxCandidates);

    for (const candidate of toTry) {
      const verified = await this.verifyCandidate(page, candidate, action);
      allCandidates.push(verified);

      if (verified.verified) {
        // Candidate works — verify with retry
        const retryResult = await this.retryVerification(page, candidate.locator);

        if (retryResult === 'pass') {
          // Record success in history
          if (this.config.recordHistory) {
            this.historyStore.recordSuccess(
              ctx.originalLocator,
              candidate.locator,
              domFingerprint,
              candidate.strategy
            );
          }

          // Train ML model on successful example
          if (this.mlModel) {
            const features = this.buildFeaturesForCandidate(candidate, historyEntries);
            this.mlModel.trainOnExample(features, true);
          }

          // Track for negative feedback
          this.healingOutcomes.set(ctx.id, {
            selector: ctx.originalLocator,
            healedSelector: candidate.locator,
            action: action || 'unknown',
            timestamp: Date.now(),
          });

          return {
            success: true,
            healedLocator: candidate.locator,
            strategyUsed: candidate.strategy,
            candidates: allCandidates,
            patchApplied: false,
            retryResult: 'pass',
            durationMs: Date.now() - startTime,
          };
        }

        // Retry failed — record failure and train model
        if (this.config.recordHistory) {
          this.historyStore.recordFailure(
            ctx.originalLocator,
            candidate.locator,
            domFingerprint
          );
        }
        if (this.mlModel) {
          const features = this.buildFeaturesForCandidate(candidate, historyEntries);
          this.mlModel.trainOnExample(features, false);
        }
        verified.verified = false;
      }
    }

    // No candidate worked
    return {
      success: false,
      candidates: allCandidates,
      patchApplied: false,
      retryResult: 'fail',
      durationMs: Date.now() - startTime,
    };
  }

  /**
   * Build ML features for a candidate.
   */
  private buildFeaturesForCandidate(
    candidate: HealedCandidate,
    historyEntries: HistoryEntry[]
  ): CandidateFeatures {
    const historyEntry = historyEntries.find(e => e.healedLocator === candidate.locator);

    return {
      pathScore: candidate.similarityScore,
      nodeScore: candidate.similarityScore * 0.8,
      combinedScore: candidate.similarityScore,
      sameTag: 0.5, // Unknown without DOM comparison
      hasId: candidate.locator.includes('#') ? 1 : 0,
      hasTestId: candidate.locator.includes('data-testid') || candidate.locator.includes('data-test') ? 1 : 0,
      hasRole: candidate.locator.includes('role=') || candidate.locator.includes('[role') ? 1 : 0,
      classOverlap: 0.5,
      attrOverlap: 0.5,
      textSimilarity: candidate.strategy.includes('text') ? 0.7 : 0.3,
      depthDifference: 0.5,
      indexDifference: 0.5,
      historySuccessRate: historyEntry
        ? historyEntry.successCount / Math.max(1, historyEntry.successCount + historyEntry.failureCount)
        : 0,
      historyUsageCount: historyEntry
        ? Math.min(1, (historyEntry.successCount + historyEntry.failureCount) / 10)
        : 0,
      detailLevel: 0.3,
      isXPath: candidate.locator.startsWith('//') ? 1 : 0,
    };
  }

  /**
   * Generate candidates using snapshot-based comparison.
   * Queries live DOM elements and compares them to the stored fingerprint.
   */
  private async generateSnapshotBasedCandidates(
    page: Page,
    storedFingerprint: ElementFingerprint,
    originalLocator: string
  ): Promise<HealedCandidate[]> {
    const candidates: HealedCandidate[] = [];

    try {
      // Get live elements matching the same tag
      const liveCandidates = await page.evaluate((tag: string) => {
        const MAX = 50;
        const elements = document.querySelectorAll(tag);
        const results: Array<{
          tag: string; id: string; classes: string[]; text: string;
          attributes: Record<string, string>; parentChain: string[];
          siblingIndex: number; selector: string;
        }> = [];

        for (let i = 0; i < Math.min(elements.length, MAX); i++) {
          const el = elements[i];

          // Parent chain
          const parentChain: string[] = [];
          let parent = el.parentElement;
          while (parent && parent !== document.documentElement) {
            const ptag = parent.tagName.toLowerCase();
            const pid = parent.id ? '#' + parent.id : '';
            const pcls = parent.classList.length > 0 ? '.' + Array.from(parent.classList).slice(0, 2).join('.') : '';
            parentChain.push(ptag + pid + pcls);
            parent = parent.parentElement;
          }

          // Sibling index
          let siblingIndex = 0;
          if (el.parentElement) {
            const siblings = el.parentElement.children;
            for (let s = 0; s < siblings.length; s++) {
              if (siblings[s] === el) { siblingIndex = s; break; }
            }
          }

          // Attributes
          const attributes: Record<string, string> = {};
          for (const attr of Array.from(el.attributes)) {
            if (!['id', 'class', 'style'].includes(attr.name)) {
              attributes[attr.name] = attr.value.substring(0, 200);
            }
          }

          // Text
          let text = '';
          for (const child of Array.from(el.childNodes)) {
            if (child.nodeType === 3) text += child.textContent || '';
          }

          // Generate a unique selector
          let selector = el.tagName.toLowerCase();
          if (el.id) {
            selector = `#${el.id}`;
          } else if (el.getAttribute('data-testid')) {
            selector = `[data-testid="${el.getAttribute('data-testid')}"]`;
          } else if (el.getAttribute('aria-label')) {
            selector = `${el.tagName.toLowerCase()}[aria-label="${el.getAttribute('aria-label')}"]`;
          } else if (el.classList.length > 0) {
            selector = `${el.tagName.toLowerCase()}.${Array.from(el.classList).join('.')}`;
          }

          results.push({
            tag: el.tagName.toLowerCase(),
            id: el.id || '',
            classes: Array.from(el.classList),
            text: text.trim().substring(0, 200),
            attributes,
            parentChain,
            siblingIndex,
            selector,
          });
        }

        return results;
      }, storedFingerprint.tag);

      // Compare each live candidate against stored fingerprint
      for (const live of liveCandidates) {
        const similarity = ElementSnapshotStore.compareFingerprintToCandidate(storedFingerprint, live);
        if (similarity >= 0.5) {
          candidates.push({
            locator: live.selector,
            strategy: 'snapshot-comparison',
            similarityScore: similarity,
            pastSuccessCount: 0,
            verified: false,
          });
        }
      }

      // Sort by similarity descending
      candidates.sort((a, b) => b.similarityScore - a.similarityScore);
    } catch {
      // Snapshot comparison failed — non-fatal
    }

    return candidates;
  }

  /**
   * Filter candidates based on action type.
   */
  private filterByAction(
    candidates: Array<{ locator: string; strategy: string; confidence: number }>,
    action: HealableAction
  ): Array<{ locator: string; strategy: string; confidence: number }> {
    // For certain actions, prefer specific element types
    switch (action) {
      case 'fill':
      case 'type':
        // Prefer inputs, textareas, contenteditable
        return candidates.filter(c => {
          const loc = c.locator.toLowerCase();
          return loc.includes('input') || loc.includes('textarea') ||
                 loc.includes('[contenteditable') || loc.includes('textbox') ||
                 loc.includes('[type=') || loc.includes('[placeholder') ||
                 // Keep data-testid and aria candidates (could be any element)
                 loc.includes('data-testid') || loc.includes('data-test') ||
                 loc.includes('aria-label') || loc.startsWith('#');
        });

      case 'selectOption':
        return candidates.filter(c => {
          const loc = c.locator.toLowerCase();
          return loc.includes('select') || loc.includes('combobox') ||
                 loc.includes('listbox') || loc.includes('data-testid') ||
                 loc.includes('data-test') || loc.startsWith('#');
        });

      case 'check':
      case 'uncheck':
        return candidates.filter(c => {
          const loc = c.locator.toLowerCase();
          return loc.includes('checkbox') || loc.includes('input') ||
                 loc.includes('[type="checkbox"') || loc.includes('[role="checkbox"') ||
                 loc.includes('data-testid') || loc.includes('data-test') ||
                 loc.startsWith('#');
        });

      case 'click':
        // Prefer interactive elements — strict anchor check (not just 'a' substring)
        return candidates.filter(c => {
          const loc = c.locator.toLowerCase();
          // Check for anchor tags properly (not just letter 'a' anywhere)
          const isAnchor = /(?:^a[\s\.\#\[:>]|^a$)/.test(loc) ||
                           loc.includes('a:has-text(') ||
                           loc.includes('a[');
          return loc.includes('button') || isAnchor ||
                 loc.includes('[role="button"') || loc.includes('[role="link"') ||
                 loc.includes('[role="tab"') || loc.includes('[role="menuitem"') ||
                 loc.includes('input') || loc.includes('img') ||
                 loc.includes('data-testid') || loc.includes('data-test') ||
                 loc.includes('aria-label') ||
                 loc.startsWith('#') || loc.includes(':has-text(') ||
                 loc.startsWith('text=') || loc.startsWith('role=') ||
                 c.confidence >= 0.8;
        });

      default:
        return candidates;
    }
  }

  /**
   * Generate candidates from all registered strategies.
   */
  private async generateCandidates(
    page: Page,
    originalLocator: string,
    html: string,
    action?: HealableAction
  ): Promise<HealedCandidate[]> {
    const candidates: HealedCandidate[] = [];

    for (const strategy of this.strategies) {
      try {
        const raw = await strategy.generateCandidates(page, originalLocator, html);
        for (const r of raw) {
          if (r.confidence >= this.config.minConfidence) {
            candidates.push({
              locator: r.locator,
              strategy: r.strategy,
              similarityScore: computeSimilarity(originalLocator, r.locator),
              pastSuccessCount: 0,
              verified: false,
            });
          }
        }
      } catch (err) {
        // Strategy failed — skip it, don't block healing
        console.warn(`[auto-heal] Strategy "${strategy.name}" failed:`, err);
      }
    }

    // Apply action-aware filtering if action is provided
    if (action) {
      const filtered = this.filterByAction(
        candidates.map(c => ({ locator: c.locator, strategy: c.strategy, confidence: c.similarityScore })),
        action
      );
      const filteredSet = new Set(filtered.map(f => f.locator));

      // Prioritize action-compatible candidates but keep others as fallback
      const compatible = candidates.filter(c => filteredSet.has(c.locator));
      const fallback = candidates.filter(c => !filteredSet.has(c.locator));
      return [...compatible, ...fallback];
    }

    return candidates;
  }

  /**
   * Convert history entries to HealedCandidates.
   */
  private buildHistoryCandidates(entries: HistoryEntry[]): HealedCandidate[] {
    return entries
      .filter((e) => e.successCount > e.failureCount)
      .map((e) => ({
        locator: e.healedLocator,
        strategy: `history-${e.strategy || 'unknown'}`,
        similarityScore: 0.5,
        pastSuccessCount: e.successCount,
        verified: false,
      }));
  }

  /**
   * Merge history and strategy candidates, deduplicate, and rank.
   * Uses semantic affinity scoring to prefer candidates that match
   * the original locator's intent (tag type, text hints, attributes).
   */
  private mergeAndRank(
    originalLocator: string,
    historyCandidates: HealedCandidate[],
    strategyCandidates: HealedCandidate[]
  ): HealedCandidate[] {
    const seen = new Set<string>();
    const merged: HealedCandidate[] = [];

    // History candidates first
    for (const c of historyCandidates) {
      if (!seen.has(c.locator) && c.locator !== originalLocator) {
        seen.add(c.locator);
        merged.push(c);
      }
    }

    // Strategy candidates
    for (const c of strategyCandidates) {
      if (!seen.has(c.locator) && c.locator !== originalLocator) {
        seen.add(c.locator);
        merged.push(c);
      }
    }

    // Compute semantic affinity for each candidate
    const origHints = this.extractLocatorHints(originalLocator);

    // Sort by: semantic affinity (weighted) > pastSuccessCount > similarityScore
    merged.sort((a, b) => {
      const affinityA = this.computeSemanticAffinity(origHints, a.locator);
      const affinityB = this.computeSemanticAffinity(origHints, b.locator);

      // Composite score: affinity is primary, then history, then similarity
      const scoreA = affinityA * 3 + a.pastSuccessCount * 0.5 + a.similarityScore;
      const scoreB = affinityB * 3 + b.pastSuccessCount * 0.5 + b.similarityScore;

      return scoreB - scoreA;
    });

    return merged;
  }

  /**
   * Extract semantic hints from an original locator string.
   * Parses tag names, text content, attribute names from the selector.
   */
  private extractLocatorHints(locator: string): {
    tags: string[];
    textHints: string[];
    attributes: string[];
    isFormElement: boolean;
    isNavElement: boolean;
  } {
    const lower = locator.toLowerCase();
    const tags: string[] = [];
    const textHints: string[] = [];
    const attributes: string[] = [];

    // Extract tag names from CSS-like selectors
    const tagMatch = lower.match(/^([a-z][a-z0-9]*)/);
    if (tagMatch) tags.push(tagMatch[1]);

    // Extract tags after spaces/combinators
    const combinatorTags = lower.match(/(?:>|\s)\s*([a-z][a-z0-9]*)/g);
    if (combinatorTags) {
      for (const t of combinatorTags) {
        const cleaned = t.replace(/[>\s]/g, '');
        if (cleaned && cleaned.length > 1) tags.push(cleaned);
      }
    }

    // Extract text hints from quotes, has-text, text=
    const textMatches = lower.match(/(?:has-text\(["']([^"']+)["']\)|text=["']([^"']+)["']|["']([^"']{2,50})["'])/g);
    if (textMatches) {
      for (const tm of textMatches) {
        const extracted = tm.replace(/.*["']([^"']+)["'].*/, '$1');
        if (extracted) textHints.push(extracted.toLowerCase());
      }
    }

    // Extract attribute names
    const attrMatches = lower.match(/\[([a-z\-]+)[\s]*[=~|^$*]/g);
    if (attrMatches) {
      for (const am of attrMatches) {
        const attrName = am.replace(/[\[\s=~|^$*]/g, '');
        if (attrName) attributes.push(attrName);
      }
    }

    // Detect form vs nav intent
    const formTags = ['input', 'textarea', 'select', 'form', 'label'];
    const navTags = ['a', 'nav', 'li', 'menu'];
    const formAttrs = ['placeholder', 'type', 'name', 'value', 'for'];
    const navIndicators = ['nav', 'menu', 'link', 'href'];

    const isFormElement = tags.some(t => formTags.includes(t)) ||
                          attributes.some(a => formAttrs.includes(a)) ||
                          lower.includes('search') || lower.includes('input');
    const isNavElement = tags.some(t => navTags.includes(t)) ||
                         lower.includes('nav-') || lower.includes('navigation') ||
                         attributes.some(a => navIndicators.includes(a));

    return { tags, textHints, attributes, isFormElement, isNavElement };
  }

  /**
   * Compute semantic affinity between original locator hints and a candidate.
   * Returns 0-1 score reflecting how well the candidate matches the original intent.
   */
  private computeSemanticAffinity(
    origHints: { tags: string[]; textHints: string[]; attributes: string[]; isFormElement: boolean; isNavElement: boolean },
    candidateLocator: string
  ): number {
    const candLower = candidateLocator.toLowerCase();
    let score = 0;
    let factors = 0;

    // 1. Tag affinity — if original was an input, prefer input candidates
    if (origHints.tags.length > 0) {
      factors += 2;
      const formTags = ['input', 'textarea', 'select'];
      const clickTags = ['button', 'a', 'img'];

      for (const origTag of origHints.tags) {
        // Direct tag match
        if (candLower.startsWith(origTag) || candLower.includes(`${origTag}[`) ||
            candLower.includes(`${origTag}:`) || candLower.includes(`${origTag}.`)) {
          score += 2;
          break;
        }
        // Category match (form element → form element, clickable → clickable)
        if (formTags.includes(origTag) && formTags.some(ft => candLower.includes(ft))) {
          score += 1.5;
          break;
        }
        if (clickTags.includes(origTag) && clickTags.some(ct => {
          if (ct === 'a') {
            return /(?:^a[\s\.\#\[:>]|^a$)/.test(candLower) || candLower.includes('a:has-text(') || candLower.includes('a[');
          }
          return candLower.includes(ct);
        })) {
          score += 1;
          break;
        }
      }
    }

    // 2. Text content affinity — if original had text hints, prefer candidates with similar text
    if (origHints.textHints.length > 0) {
      factors += 2;
      for (const hint of origHints.textHints) {
        if (candLower.includes(hint)) {
          score += 2;
          break;
        }
        // Partial word match
        const hintWords = hint.split(/\s+/);
        const matchedWords = hintWords.filter(w => w.length > 2 && candLower.includes(w));
        if (matchedWords.length > 0) {
          score += (matchedWords.length / hintWords.length) * 1.5;
          break;
        }
      }
    }

    // 3. Form vs Nav intent matching — penalize mismatches
    if (origHints.isFormElement) {
      factors += 1;
      const candIsForm = candLower.includes('input') || candLower.includes('textarea') ||
                         candLower.includes('select') || candLower.includes('placeholder') ||
                         candLower.includes('textbox') || candLower.includes('search');
      const candIsNav = /(?:^a[\s\.\#\[:>]|^a$)/.test(candLower) ||
                        candLower.includes('a:has-text(') || candLower.includes('nav');
      if (candIsForm) score += 1;
      if (candIsNav) score -= 0.5; // Penalize nav elements when looking for form elements
    }

    if (origHints.isNavElement) {
      factors += 1;
      const candIsNav = /(?:^a[\s\.\#\[:>]|^a$)/.test(candLower) ||
                        candLower.includes('a:has-text(') || candLower.includes(':has-text(') ||
                        candLower.startsWith('text=') || candLower.includes('nav');
      if (candIsNav) score += 1;
    }

    // 4. Attribute affinity
    if (origHints.attributes.length > 0) {
      factors += 1;
      for (const attr of origHints.attributes) {
        if (candLower.includes(attr)) {
          score += 1;
          break;
        }
      }
    }

    // Normalize
    return factors > 0 ? Math.max(0, Math.min(1, score / factors)) : 0.5;
  }

  /**
   * Verify a candidate locator resolves to exactly one element
   * AND the element type is compatible with the intended action.
   */
  private async verifyCandidate(
    page: Page,
    candidate: HealedCandidate,
    action?: HealableAction
  ): Promise<HealedCandidate> {
    try {
      const locator = page.locator(candidate.locator);
      await locator.waitFor({
        state: 'attached',
        timeout: this.config.verifyTimeout,
      });

      const count = await locator.count();
      if (count !== 1) {
        return { ...candidate, verified: false };
      }

      // Element type validation based on action
      if (action) {
        const isValidType = await this.validateElementType(page, candidate.locator, action);
        if (!isValidType) {
          return { ...candidate, verified: false };
        }
      }

      return { ...candidate, verified: true };
    } catch {
      return { ...candidate, verified: false };
    }
  }

  /**
   * Validate that the element type is compatible with the action.
   * For example, 'fill' requires input/textarea/contenteditable elements.
   */
  private async validateElementType(
    page: Page,
    locatorStr: string,
    action: HealableAction
  ): Promise<boolean> {
    try {
      // Use page.evaluate with the locator to get element info
      const elementInfo = await page.evaluate((selector: string) => {
        // Try to find element using various selector methods
        let el: Element | null = null;

        try {
          // Handle different selector formats
          if (selector.startsWith('role=')) {
            // Role selectors - can't easily query, assume valid
            return { tagName: 'unknown', type: '', role: '', isContentEditable: false, isDisabled: false, found: true };
          } else if (selector.startsWith('text=') || selector.includes(':has-text(')) {
            // Text selectors - can't easily query, assume valid
            return { tagName: 'unknown', type: '', role: '', isContentEditable: false, isDisabled: false, found: true };
          } else {
            el = document.querySelector(selector);
          }
        } catch {
          return { tagName: 'unknown', type: '', role: '', isContentEditable: false, isDisabled: false, found: false };
        }

        if (!el) {
          return { tagName: 'unknown', type: '', role: '', isContentEditable: false, isDisabled: false, found: false };
        }

        const tagName = el.tagName.toLowerCase();
        const type = el.getAttribute('type')?.toLowerCase() || '';
        const role = el.getAttribute('role')?.toLowerCase() || '';
        const isContentEditable = (el as HTMLElement).isContentEditable || false;
        const isDisabled = (el as HTMLInputElement).disabled || el.getAttribute('aria-disabled') === 'true';

        return { tagName, type, role, isContentEditable, isDisabled, found: true };
      }, locatorStr);

      // If element wasn't found or selector couldn't be queried, let Playwright handle it
      if (!elementInfo.found || elementInfo.tagName === 'unknown') {
        return true; // Let verification pass, Playwright will catch actual issues
      }

      switch (action) {
        case 'fill':
        case 'type':
          // Must be input (text-like), textarea, or contenteditable
          if (elementInfo.tagName === 'input') {
            const textInputTypes = ['text', 'email', 'password', 'search', 'tel', 'url', 'number', ''];
            return textInputTypes.includes(elementInfo.type) && !elementInfo.isDisabled;
          }
          if (elementInfo.tagName === 'textarea') {
            return !elementInfo.isDisabled;
          }
          if (elementInfo.isContentEditable) {
            return true;
          }
          if (elementInfo.role === 'textbox') {
            return true;
          }
          return false;

        case 'selectOption':
          return elementInfo.tagName === 'select' ||
                 elementInfo.role === 'combobox' ||
                 elementInfo.role === 'listbox';

        case 'check':
        case 'uncheck':
          if (elementInfo.tagName === 'input') {
            return elementInfo.type === 'checkbox' || elementInfo.type === 'radio';
          }
          return elementInfo.role === 'checkbox' || elementInfo.role === 'radio';

        case 'click':
        case 'hover':
        case 'focus':
          // Most elements can be clicked/hovered/focused
          // But exclude non-interactive elements like meta, style, script
          const nonInteractive = ['meta', 'style', 'script', 'link', 'head', 'title', 'noscript'];
          return !nonInteractive.includes(elementInfo.tagName);

        case 'press':
          // Press works on focusable elements
          return true;

        default:
          return true;
      }
    } catch {
      // If we can't evaluate, assume it's invalid
      return false;
    }
  }

  /**
   * Retry verification: re-check the locator resolves after a short delay.
   */
  private async retryVerification(
    page: Page,
    locatorStr: string
  ): Promise<'pass' | 'fail'> {
    await new Promise((resolve) => setTimeout(resolve, 200));

    try {
      const locator = page.locator(locatorStr);
      await locator.waitFor({
        state: 'attached',
        timeout: this.config.verifyTimeout,
      });

      const count = await locator.count();
      return count === 1 ? 'pass' : 'fail';
    } catch {
      return 'fail';
    }
  }
}
