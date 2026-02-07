/**
 * candidateCache.ts
 *
 * In-memory cache for locator candidates to avoid re-scanning
 * the full DOM on repeated failures within the same page state.
 * Keyed by URL + DOM fingerprint. Auto-expires after TTL.
 */

interface CacheEntry {
  candidates: Array<{ locator: string; strategy: string; confidence: number }>;
  timestamp: number;
  domFingerprint: string;
}

export class CandidateCache {
  private cache = new Map<string, CacheEntry>();
  private readonly ttlMs: number;
  private readonly maxSize: number;

  constructor(ttlMs: number = 30000, maxSize: number = 50) {
    this.ttlMs = ttlMs;
    this.maxSize = maxSize;
  }

  /**
   * Generate a cache key from URL and DOM fingerprint.
   */
  private makeKey(url: string, domFingerprint: string): string {
    return url + '::' + domFingerprint;
  }

  /**
   * Get cached candidates if still valid.
   */
  get(url: string, domFingerprint: string): Array<{ locator: string; strategy: string; confidence: number }> | null {
    const key = this.makeKey(url, domFingerprint);
    const entry = this.cache.get(key);
    if (!entry) return null;

    // Check TTL
    if (Date.now() - entry.timestamp > this.ttlMs) {
      this.cache.delete(key);
      return null;
    }

    return entry.candidates;
  }

  /**
   * Store candidates in cache.
   */
  set(
    url: string,
    domFingerprint: string,
    candidates: Array<{ locator: string; strategy: string; confidence: number }>
  ): void {
    // Evict oldest if at capacity
    if (this.cache.size >= this.maxSize) {
      let oldestKey = '';
      let oldestTime = Infinity;
      for (const [k, v] of this.cache) {
        if (v.timestamp < oldestTime) {
          oldestTime = v.timestamp;
          oldestKey = k;
        }
      }
      if (oldestKey) this.cache.delete(oldestKey);
    }

    this.cache.set(this.makeKey(url, domFingerprint), {
      candidates,
      timestamp: Date.now(),
      domFingerprint,
    });
  }

  /**
   * Invalidate cache for a URL (e.g., after navigation).
   */
  invalidateUrl(url: string): void {
    for (const [key] of this.cache) {
      if (key.startsWith(url + '::')) {
        this.cache.delete(key);
      }
    }
  }

  /**
   * Clear all cached entries.
   */
  clear(): void {
    this.cache.clear();
  }

  /**
   * Get cache stats for debugging.
   */
  stats(): { size: number; maxSize: number; ttlMs: number } {
    return { size: this.cache.size, maxSize: this.maxSize, ttlMs: this.ttlMs };
  }
}
