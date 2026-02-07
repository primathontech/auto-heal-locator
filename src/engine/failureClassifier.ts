/**
 * failureClassifier.ts
 *
 * Classifies Playwright errors to determine whether they are healable
 * (locator resolution failures) or non-healable (assertion mismatches,
 * API failures, visibility checks on resolved locators, etc.).
 *
 * HEALING TRIGGER RULES:
 * ✅ Healable: locator not found, timeout waiting for selector, strict mode violation
 * ❌ Non-healable: assertion mismatches, text/value mismatches, API failures, visibility checks
 */

export enum FailureType {
  /** Locator could not find any matching element */
  LOCATOR_NOT_FOUND = 'LOCATOR_NOT_FOUND',
  /** Timed out waiting for a selector to appear */
  TIMEOUT_WAITING_FOR_SELECTOR = 'TIMEOUT_WAITING_FOR_SELECTOR',
  /** Strict mode found multiple elements when one was expected */
  STRICT_MODE_VIOLATION = 'STRICT_MODE_VIOLATION',
  /** Assertion mismatch — NOT healable */
  ASSERTION_MISMATCH = 'ASSERTION_MISMATCH',
  /** Text or value mismatch — NOT healable */
  TEXT_VALUE_MISMATCH = 'TEXT_VALUE_MISMATCH',
  /** API or network failure — NOT healable */
  API_FAILURE = 'API_FAILURE',
  /** Visibility check failure on a resolved locator — NOT healable */
  VISIBILITY_CHECK = 'VISIBILITY_CHECK',
  /** Unknown failure type — NOT healable */
  UNKNOWN = 'UNKNOWN',
}

export interface ClassificationResult {
  type: FailureType;
  healable: boolean;
  reason: string;
  originalMessage: string;
}

/**
 * Patterns that indicate a HEALABLE locator resolution failure.
 * Each entry maps a regex to a FailureType.
 */
const HEALABLE_PATTERNS: Array<{ pattern: RegExp; type: FailureType }> = [
  // Locator not found patterns
  {
    pattern: /no element matches locator/i,
    type: FailureType.LOCATOR_NOT_FOUND,
  },
  {
    pattern: /locator resolved to no elements/i,
    type: FailureType.LOCATOR_NOT_FOUND,
  },
  {
    pattern: /failed to find element matching selector/i,
    type: FailureType.LOCATOR_NOT_FOUND,
  },
  {
    pattern: /element not found/i,
    type: FailureType.LOCATOR_NOT_FOUND,
  },
  {
    pattern: /selector resolved to hidden/i,
    type: FailureType.LOCATOR_NOT_FOUND,
  },
  {
    pattern: /waiting for locator\b.*\btimeout/i,
    type: FailureType.LOCATOR_NOT_FOUND,
  },

  // Timeout waiting for selector
  {
    pattern: /timeout.*waiting for selector/i,
    type: FailureType.TIMEOUT_WAITING_FOR_SELECTOR,
  },
  {
    pattern: /waiting for selector.*timeout/i,
    type: FailureType.TIMEOUT_WAITING_FOR_SELECTOR,
  },
  {
    pattern: /exceeded.*timeout.*selector/i,
    type: FailureType.TIMEOUT_WAITING_FOR_SELECTOR,
  },
  {
    pattern: /timeout \d+ms exceeded.*locator/i,
    type: FailureType.TIMEOUT_WAITING_FOR_SELECTOR,
  },
  // Playwright's actual error format: "locator.ACTION: Timeout Xms exceeded."
  {
    pattern: /locator\.\w+:\s*Timeout \d+ms exceeded/i,
    type: FailureType.TIMEOUT_WAITING_FOR_SELECTOR,
  },
  // Also match "Timeout Xms exceeded" standalone (generic Playwright timeout)
  {
    pattern: /^Timeout \d+ms exceeded/i,
    type: FailureType.TIMEOUT_WAITING_FOR_SELECTOR,
  },

  // Strict mode violation
  {
    pattern: /strict mode violation/i,
    type: FailureType.STRICT_MODE_VIOLATION,
  },
  {
    pattern: /locator resolved to \d+ elements/i,
    type: FailureType.STRICT_MODE_VIOLATION,
  },
];

/**
 * Patterns that indicate a NON-HEALABLE failure.
 * These are checked BEFORE healable patterns to prevent false positives.
 */
const NON_HEALABLE_PATTERNS: Array<{ pattern: RegExp; type: FailureType }> = [
  // Assertion mismatches
  {
    pattern: /expect\(.*\)\.(toBe|toEqual|toContain|toMatch|toHave)/i,
    type: FailureType.ASSERTION_MISMATCH,
  },
  {
    pattern: /expected.*to (be|equal|contain|match|have)/i,
    type: FailureType.ASSERTION_MISMATCH,
  },
  {
    pattern: /assertion failed/i,
    type: FailureType.ASSERTION_MISMATCH,
  },
  {
    pattern: /AssertionError/i,
    type: FailureType.ASSERTION_MISMATCH,
  },

  // Text/value mismatches
  {
    pattern: /expected string.*received string/i,
    type: FailureType.TEXT_VALUE_MISMATCH,
  },
  {
    pattern: /expected.*but (got|received)/i,
    type: FailureType.TEXT_VALUE_MISMATCH,
  },
  {
    pattern: /toHaveText.*but received/i,
    type: FailureType.TEXT_VALUE_MISMATCH,
  },
  {
    pattern: /toHaveValue.*but received/i,
    type: FailureType.TEXT_VALUE_MISMATCH,
  },

  // API failures
  {
    pattern: /net::ERR_/i,
    type: FailureType.API_FAILURE,
  },
  {
    pattern: /ERR_CONNECTION/i,
    type: FailureType.API_FAILURE,
  },
  {
    pattern: /ECONNREFUSED/i,
    type: FailureType.API_FAILURE,
  },
  {
    pattern: /fetch failed/i,
    type: FailureType.API_FAILURE,
  },
  {
    pattern: /navigation failed.*net::/i,
    type: FailureType.API_FAILURE,
  },

  // Visibility checks on resolved locators
  {
    pattern: /element is not visible/i,
    type: FailureType.VISIBILITY_CHECK,
  },
  {
    pattern: /element is not enabled/i,
    type: FailureType.VISIBILITY_CHECK,
  },
  {
    pattern: /element is outside of the viewport/i,
    type: FailureType.VISIBILITY_CHECK,
  },
];

/**
 * Classifies a Playwright error to determine if it is healable.
 *
 * Priority:
 *  1. Check non-healable patterns first (prevents false positive healing)
 *  2. Check healable patterns
 *  3. Default to UNKNOWN (non-healable)
 */
export function classifyFailure(error: Error | string): ClassificationResult {
  const message = typeof error === 'string' ? error : error.message;

  // 1. Check non-healable patterns FIRST
  for (const { pattern, type } of NON_HEALABLE_PATTERNS) {
    if (pattern.test(message)) {
      return {
        type,
        healable: false,
        reason: `Non-healable failure: ${type}`,
        originalMessage: message,
      };
    }
  }

  // 2. Check healable patterns
  for (const { pattern, type } of HEALABLE_PATTERNS) {
    if (pattern.test(message)) {
      return {
        type,
        healable: true,
        reason: `Healable locator failure: ${type}`,
        originalMessage: message,
      };
    }
  }

  // 3. Default: unknown → non-healable
  return {
    type: FailureType.UNKNOWN,
    healable: false,
    reason: 'Unknown failure type — not safe to heal',
    originalMessage: message,
  };
}

/**
 * Quick boolean check — is this error healable?
 */
export function isHealable(error: Error | string): boolean {
  return classifyFailure(error).healable;
}
