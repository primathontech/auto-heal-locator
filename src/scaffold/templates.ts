/**
 * scaffold/templates.ts
 *
 * Template functions for quick-starting auto-heal in any project.
 *
 * Each template is a function returning a string ready for writing to disk.
 * Templates support placeholders and customization via config objects.
 *
 * Usage:
 *   const setupContent = getHealingSetupTemplate({ projectRoot: '/path/to/project' });
 *   fs.writeFileSync('healingSetup.js', setupContent);
 */

/**
 * Configuration for healing setup template.
 */
export interface HealingSetupConfig {
  /** Project root directory (relative or absolute) */
  projectRoot: string;
  /** Whether auto-heal is enabled by default */
  autoHealEnabled?: boolean;
  /** Whether patches should be auto-applied */
  autoApplyPatches?: boolean;
  /** Custom model path (relative to project root) */
  modelPath?: string;
  /** Custom history path */
  historyPath?: string;
  /** Custom report directory */
  reportDir?: string;
  /** Dashboard port */
  dashboardPort?: number;
}

/**
 * Configuration for mutation bank template.
 */
export interface MutationBankConfig {
  /** List of elements to create mutations for */
  elements: Array<{
    name: string;
    selector: string;
    description?: string;
  }>;
  /** Whether to include XPath mutations */
  includeXPath?: boolean;
}

/**
 * Get the healingSetup.js template.
 *
 * This is the main entry point for initializing auto-heal in a project.
 * It exports a function that should be called to set up healing before tests run.
 *
 * Example usage in a test file:
 *   const healing = require('./healingSetup');
 *   before(async () => {
 *     await healing({ autoApplyPatches: true });
 *   });
 *
 * @param config - Configuration for the setup
 * @returns Complete healingSetup.js content
 */
export function getHealingSetupTemplate(config: HealingSetupConfig): string {
  const {
    projectRoot = '.',
    autoHealEnabled = true,
    autoApplyPatches = false,
    modelPath = '.auto-heal/model.json',
    historyPath = '.auto-heal/history.json',
    reportDir = '.auto-heal/reports',
    dashboardPort = 7200,
  } = config;

  return `/**
 * healingSetup.js
 *
 * Auto-generated healing setup for auto-heal-locators.
 * Call this before running tests to initialize healing.
 *
 * Generated: ${new Date().toISOString()}
 */

const path = require('path');
const { initAutoHeal } = require('auto-heal-locators');

/**
 * Initialize auto-heal for this project.
 *
 * @param {Object} overrides - Override configuration
 * @returns {Promise<Object>} Healing manager instance
 */
async function setupAutoHeal(overrides = {}) {
  const projectRoot = '${projectRoot}';
  const absRoot = path.resolve(__dirname, projectRoot);

  const config = {
    projectRoot: absRoot,
    autoHealEnabled: process.env.AUTO_HEAL_ENABLED !== 'false' && ${autoHealEnabled},
    autoApplyPatches: process.env.AUTO_HEAL_APPLY === 'true' || ${autoApplyPatches},
    modelPath: path.join(absRoot, '${modelPath}'),
    historyPath: path.join(absRoot, '${historyPath}'),
    reportDir: path.join(absRoot, '${reportDir}'),
    dashboardPort: process.env.AUTO_HEAL_DASHBOARD_PORT || ${dashboardPort},
    verbose: process.env.AUTO_HEAL_VERBOSE === 'true',
    ...overrides,
  };

  try {
    const healing = await initAutoHeal(config);
    console.log('[auto-heal] Initialized successfully');
    console.log('[auto-heal] Model path:', config.modelPath);
    console.log('[auto-heal] Auto-apply:', config.autoApplyPatches ? 'enabled' : 'disabled');
    return healing;
  } catch (err) {
    console.error('[auto-heal] Failed to initialize:', err.message);
    throw err;
  }
}

module.exports = setupAutoHeal;
module.exports.setupAutoHeal = setupAutoHeal;
`;
}

/**
 * Get the healingFixture.js template for Playwright.
 *
 * This fixture integrates auto-heal with Playwright tests.
 * Use it by importing and calling test() instead of test from @playwright/test:
 *
 *   const { test } = require('./healingFixture');
 *   test('my test', async ({ page, healing }) => { ... });
 *
 * @returns Complete healingFixture.js content
 */
export function getHealingFixtureTemplate(): string {
  return `/**
 * healingFixture.js
 *
 * Auto-generated Playwright fixture for auto-heal-locators.
 * Use this instead of @playwright/test for tests with healing enabled.
 *
 * Example:
 *   const { test } = require('./healingFixture');
 *
 *   test('login and navigate', async ({ page, healing }) => {
 *     await healing.goWithHealing(page, 'https://example.com');
 *     // ... test code ...
 *   });
 */

const { test: base } = require('@playwright/test');
const setupAutoHeal = require('./healingSetup');

let healingInstance = null;

const test = base.extend({
  /**
   * Fixture: healing manager instance
   * Available as { healing } in test parameters
   */
  healing: async ({}, use) => {
    if (!healingInstance) {
      healingInstance = await setupAutoHeal();
    }
    await use(healingInstance);
  },

  /**
   * Fixture: auto-heal-enabled page
   * Wraps the default page fixture with healing interceptors
   */
  page: async ({ page }, use) => {
    if (healingInstance && healingInstance.interceptPage) {
      healingInstance.interceptPage(page);
    }

    await use(page);

    if (healingInstance && healingInstance.uninterceptPage) {
      healingInstance.uninterceptPage(page);
    }
  },

  /**
   * Fixture: auto-heal-enabled context
   * Wraps the default context fixture with healing interceptors
   */
  context: async ({ context }, use) => {
    if (healingInstance && healingInstance.interceptContext) {
      healingInstance.interceptContext(context);
    }

    await use(context);

    if (healingInstance && healingInstance.uninterceptContext) {
      healingInstance.uninterceptContext(context);
    }
  },
});

module.exports = { test };
`;
}

/**
 * Get the minimal playwright.config.js changes needed for auto-heal.
 *
 * Returns a config snippet to add to playwright.config.js.
 * The key changes are:
 * - Screenshot/trace settings for debugging healed locators
 * - Timeout adjustments
 * - Reporter configuration
 *
 * @returns Configuration patch content
 */
export function getPlaywrightConfigPatch(): string {
  return `/**
 * Add these settings to your playwright.config.js for auto-heal integration:
 */

// In the main config object:
{
  // Increase timeouts slightly to allow for healing attempts
  timeout: 30000, // increased from default 30000
  navigationTimeout: 30000,
  actionTimeout: 10000,

  use: {
    // Enable screenshots and traces for debugging healed locators
    screenshot: 'only-on-failure',
    trace: 'on-first-retry',

    // Optional: capture video of failed tests
    video: 'retain-on-failure',
  },

  // Optional: add a custom reporter for auto-heal events
  reporter: [
    ['html'],
    // Auto-heal events are logged to console and history.json
  ],

  // Recommended: use healing fixture
  testDir: './tests',
  // Each test file should import { test } from './healingFixture'
}
`;
}

/**
 * Get the package.json scripts patch.
 *
 * Returns recommended scripts to add to package.json for auto-heal operations.
 * Each script is a one-liner for common auto-heal tasks.
 *
 * @returns JSON object with recommended scripts (parse and merge with existing)
 */
export function getPackageJsonPatch(): {
  scripts: Record<string, string>;
  devDependencies?: Record<string, string>;
} {
  return {
    scripts: {
      'test:heal': 'AUTO_HEAL_ENABLED=true playwright test',
      'test:heal:apply': 'AUTO_HEAL_APPLY=true AUTO_HEAL_ENABLED=true playwright test',
      'heal:init': 'auto-heal register',
      'heal:status': 'auto-heal rollout status',
      'heal:dashboard': 'auto-heal dashboard',
      'heal:report': 'auto-heal report',
      'heal:history': 'auto-heal history',
      'heal:clear': 'auto-heal clear-history',
      'heal:merge': 'auto-heal rollout merge-models',
      'heal:distribute': 'auto-heal rollout distribute',
      'heal:analyze': 'auto-heal analyze',
    },
    devDependencies: {
      'auto-heal-locators': '^1.0.0',
      '@playwright/test': '^1.40.0',
    },
  };
}

/**
 * Get a starter locator-mutations.js template.
 *
 * This file defines mutations (alternative selectors) for fragile locators.
 * Auto-heal learns to rank these mutations based on success/failure outcomes.
 *
 * @param config - Configuration with list of elements
 * @returns Complete locator-mutations.js content
 */
export function getMutationBankTemplate(config: MutationBankConfig): string {
  const { elements, includeXPath = true } = config;

  let mutationsCode = '';

  for (const el of elements) {
    const safeName = el.name.replace(/[^a-zA-Z0-9_]/g, '_');
    const comment = el.description ? `\n  // ${el.description}` : '';

    mutationsCode += `
  '${safeName}': [${comment}
    {
      type: 'css',
      selector: '${el.selector}',
      description: 'Original CSS selector',
    },
`;

    // Add some common XPath variations if enabled
    if (includeXPath) {
      mutationsCode += `    {
      type: 'xpath',
      selector: '//${getTagFromSelector(el.selector)}[@class="${getClassFromSelector(
        el.selector
      )}"]',
      description: 'XPath with tag and class',
    },`;
    }

    mutationsCode += `
  ],
`;
  }

  return `/**
 * locator-mutations.js
 *
 * Mutation bank for auto-heal-locators.
 * Defines alternative selectors (mutations) for fragile locators.
 *
 * Auto-heal evaluates these mutations when the original selector fails,
 * and learns which mutations are most reliable.
 *
 * Generated: ${new Date().toISOString()}
 */

module.exports = {${mutationsCode}
};
`;
}

// ─────────────────────────────────────────────────────────────────────────
// INTERNAL HELPERS
// ─────────────────────────────────────────────────────────────────────────

/**
 * Extract tag name from a CSS selector (simple heuristic).
 */
function getTagFromSelector(selector: string): string {
  const match = selector.match(/^([a-zA-Z0-9-]+)/);
  return match ? match[1] : '*';
}

/**
 * Extract class name from a CSS selector (simple heuristic).
 */
function getClassFromSelector(selector: string): string {
  const match = selector.match(/\.([a-zA-Z0-9_-]+)/);
  return match ? match[1] : '*';
}

/**
 * Full template bundle for quick project setup.
 */
export interface TemplateBundle {
  setupFile: string;
  fixtureFile: string;
  configPatch: string;
  packagePatch: string;
}

/**
 * Get a complete bundle of templates for a new project.
 *
 * @param config - Healing setup configuration
 * @returns All templates needed for a quick start
 */
export function getTemplateBundle(config: HealingSetupConfig): TemplateBundle {
  return {
    setupFile: getHealingSetupTemplate(config),
    fixtureFile: getHealingFixtureTemplate(),
    configPatch: getPlaywrightConfigPatch(),
    packagePatch: JSON.stringify(getPackageJsonPatch(), null, 2),
  };
}
