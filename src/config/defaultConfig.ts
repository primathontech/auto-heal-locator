/**
 * defaultConfig.ts
 *
 * Central configuration for the auto-heal-locators tool.
 * All settings can be overridden via environment variables or CLI flags.
 */

import * as path from 'path';

/**
 * Full configuration shape.
 */
export interface AutoHealConfig {
  /** Enable healing (default: true) */
  enabled: boolean;

  /** Enable auto-apply of patches to test files (default: false, gated by AUTO_HEAL_APPLY env) */
  autoApply: boolean;

  /** Timeout for locator resolution in ms */
  locatorTimeout: number;

  /** Maximum candidates to try per failure */
  maxCandidates: number;

  /** Timeout for verifying a candidate locator in ms */
  verifyTimeout: number;

  /** Minimum confidence threshold for candidates */
  minConfidence: number;

  /** Path to the history file */
  historyFilePath: string;

  /** Directory for report output */
  reportDir: string;

  /** Enable verbose logging */
  verbose: boolean;

  /** Directory for backup files before patching */
  backupDir: string;

  /** Directory for diff/patch files */
  patchDir: string;
}

/**
 * Default configuration values.
 */
export const DEFAULT_CONFIG: AutoHealConfig = {
  enabled: true,
  autoApply: false,
  locatorTimeout: 5000,
  maxCandidates: 10,
  verifyTimeout: 3000,
  minConfidence: 0.3,
  historyFilePath: path.join(process.cwd(), '.auto-heal', 'history.json'),
  reportDir: path.join(process.cwd(), '.auto-heal', 'reports'),
  verbose: false,
  backupDir: path.join(process.cwd(), '.auto-heal', 'backups'),
  patchDir: path.join(process.cwd(), '.auto-heal', 'patches'),
};

/**
 * Load configuration from environment variables, merging with defaults.
 */
export function loadConfig(overrides?: Partial<AutoHealConfig>): AutoHealConfig {
  const envConfig: Partial<AutoHealConfig> = {};

  // AUTO_HEAL_APPLY env var is the gate for auto-apply
  if (process.env.AUTO_HEAL_APPLY === 'true') {
    envConfig.autoApply = true;
  }

  if (process.env.AUTO_HEAL_ENABLED === 'false') {
    envConfig.enabled = false;
  }

  if (process.env.AUTO_HEAL_VERBOSE === 'true') {
    envConfig.verbose = true;
  }

  if (process.env.AUTO_HEAL_TIMEOUT) {
    const t = parseInt(process.env.AUTO_HEAL_TIMEOUT, 10);
    if (!isNaN(t)) envConfig.locatorTimeout = t;
  }

  if (process.env.AUTO_HEAL_MAX_CANDIDATES) {
    const m = parseInt(process.env.AUTO_HEAL_MAX_CANDIDATES, 10);
    if (!isNaN(m)) envConfig.maxCandidates = m;
  }

  if (process.env.AUTO_HEAL_HISTORY_PATH) {
    envConfig.historyFilePath = process.env.AUTO_HEAL_HISTORY_PATH;
  }

  if (process.env.AUTO_HEAL_REPORT_DIR) {
    envConfig.reportDir = process.env.AUTO_HEAL_REPORT_DIR;
  }

  return {
    ...DEFAULT_CONFIG,
    ...envConfig,
    ...overrides,
  };
}
