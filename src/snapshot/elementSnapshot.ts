/**
 * elementSnapshot.ts
 *
 * Captures element fingerprints on successful locator resolution.
 * Stores tag, id, classes, text, attributes, parent chain, sibling index,
 * and bounding rect for comparison when the locator later breaks.
 *
 * Persisted to .auto-heal/snapshots.json keyed by locator string.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { Page } from 'playwright';

export interface ElementFingerprint {
  tag: string;
  id: string;
  classes: string[];
  text: string;
  attributes: Record<string, string>;
  parentChain: string[]; // array of ancestor tags from element up to body
  siblingIndex: number;
  siblingCount: number;
  rect: { x: number; y: number; width: number; height: number } | null;
  capturedAt: string;
  url: string;
}

interface SnapshotStore {
  version: 1;
  snapshots: Record<string, ElementFingerprint>; // keyed by locator string
}

export class ElementSnapshotStore {
  private readonly filePath: string;
  private data: SnapshotStore;

  constructor(filePath: string) {
    this.filePath = filePath;
    this.data = this.load();
  }

  private load(): SnapshotStore {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf-8');
        const parsed = JSON.parse(raw) as SnapshotStore;
        if (parsed.version === 1 && parsed.snapshots) return parsed;
      }
    } catch {}
    return { version: 1, snapshots: {} };
  }

  private save(): void {
    try {
      const dir = path.dirname(this.filePath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf-8');
    } catch {}
  }

  /**
   * Capture a fingerprint for a locator that just succeeded.
   * Runs page.evaluate to extract element details.
   */
  async capture(page: Page, selector: string): Promise<ElementFingerprint | null> {
    try {
      const fingerprint = await page.evaluate((sel: string) => {
        let el: Element | null = null;
        try { el = document.querySelector(sel); } catch {}
        if (!el) return null;

        // Parent chain
        const parentChain: string[] = [];
        let parent = el.parentElement;
        while (parent && parent !== document.documentElement) {
          const tag = parent.tagName.toLowerCase();
          const id = parent.id ? '#' + parent.id : '';
          const cls = parent.classList.length > 0 ? '.' + Array.from(parent.classList).slice(0, 2).join('.') : '';
          parentChain.push(tag + id + cls);
          parent = parent.parentElement;
        }

        // Sibling info
        let siblingIndex = 0;
        let siblingCount = 0;
        if (el.parentElement) {
          const siblings = el.parentElement.children;
          siblingCount = siblings.length;
          for (let i = 0; i < siblings.length; i++) {
            if (siblings[i] === el) { siblingIndex = i; break; }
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

        // Rect
        const rect = el.getBoundingClientRect();

        return {
          tag: el.tagName.toLowerCase(),
          id: el.id || '',
          classes: Array.from(el.classList),
          text: text.trim().substring(0, 200),
          attributes,
          parentChain,
          siblingIndex,
          siblingCount,
          rect: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
          capturedAt: new Date().toISOString(),
          url: window.location.href,
        };
      }, selector);

      if (fingerprint) {
        this.data.snapshots[selector] = fingerprint as ElementFingerprint;
        this.save();
      }
      return fingerprint as ElementFingerprint | null;
    } catch {
      return null;
    }
  }

  /**
   * Get the stored fingerprint for a locator.
   */
  get(selector: string): ElementFingerprint | null {
    return this.data.snapshots[selector] || null;
  }

  /**
   * Check if we have a fingerprint for a locator.
   */
  has(selector: string): boolean {
    return selector in this.data.snapshots;
  }

  /**
   * Get all stored snapshots (for analysis).
   */
  getAll(): Record<string, ElementFingerprint> {
    return { ...this.data.snapshots };
  }

  /**
   * Compute a similarity score between a stored fingerprint and a live candidate.
   * Returns 0-1 where 1 = perfect match.
   */
  static compareFingerprintToCandidate(
    stored: ElementFingerprint,
    candidate: {
      tag: string; id: string; classes: string[]; text: string;
      attributes: Record<string, string>; parentChain: string[];
      siblingIndex: number;
    }
  ): number {
    let score = 0;
    let weights = 0;

    // Tag match (20%)
    const tagWeight = 0.20;
    if (stored.tag === candidate.tag) score += tagWeight;
    weights += tagWeight;

    // Text similarity (25%)
    const textWeight = 0.25;
    if (stored.text && candidate.text) {
      if (stored.text === candidate.text) {
        score += textWeight;
      } else {
        const wordsA = new Set(stored.text.toLowerCase().split(/\s+/).filter(Boolean));
        const wordsB = new Set(candidate.text.toLowerCase().split(/\s+/).filter(Boolean));
        let inter = 0;
        for (const w of wordsA) if (wordsB.has(w)) inter++;
        const union = wordsA.size + wordsB.size - inter;
        if (union > 0) score += textWeight * (inter / union);
      }
    } else if (!stored.text && !candidate.text) {
      score += textWeight * 0.5;
    }
    weights += textWeight;

    // Class overlap (20%)
    const classWeight = 0.20;
    if (stored.classes.length > 0 || candidate.classes.length > 0) {
      const setA = new Set(stored.classes);
      const setB = new Set(candidate.classes);
      let inter = 0;
      for (const c of setA) if (setB.has(c)) inter++;
      const union = setA.size + setB.size - inter;
      if (union > 0) score += classWeight * (inter / union);
    } else {
      score += classWeight * 0.5;
    }
    weights += classWeight;

    // Parent chain similarity (20%)
    const parentWeight = 0.20;
    if (stored.parentChain.length > 0 && candidate.parentChain.length > 0) {
      const maxLen = Math.max(stored.parentChain.length, candidate.parentChain.length);
      let matches = 0;
      for (let i = 0; i < Math.min(stored.parentChain.length, candidate.parentChain.length); i++) {
        if (stored.parentChain[i] === candidate.parentChain[i]) matches++;
      }
      score += parentWeight * (matches / maxLen);
    }
    weights += parentWeight;

    // Attribute overlap (15%)
    const attrWeight = 0.15;
    const aKeys = Object.keys(stored.attributes);
    const bKeys = Object.keys(candidate.attributes);
    if (aKeys.length > 0 || bKeys.length > 0) {
      const setA = new Set(aKeys);
      let inter = 0;
      for (const k of bKeys) {
        if (setA.has(k) && stored.attributes[k] === candidate.attributes[k]) inter++;
      }
      const union = new Set([...aKeys, ...bKeys]).size;
      if (union > 0) score += attrWeight * (inter / union);
    } else {
      score += attrWeight * 0.5;
    }
    weights += attrWeight;

    return weights > 0 ? score / weights : 0;
  }
}
