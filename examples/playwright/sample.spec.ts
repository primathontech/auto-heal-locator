/**
 * sample.spec.ts
 *
 * Example Playwright test demonstrating the auto-heal-locators integration.
 * Shows the per-action healing pattern: withHealing(page).click(selector)
 */

// In a real project, import from 'auto-heal-locators' after installing
import { withHealing, HealingPage } from '../../src/adapter/playwrightAdapter';
import { HealingEngine } from '../../src/engine/healingEngine';
import { HistoryStore } from '../../src/history/historyStore';
import { loadConfig } from '../../src/config/defaultConfig';
import { JsonReporter } from '../../src/report/jsonReporter';
import { HtmlReporter } from '../../src/report/htmlReporter';
import { applyPatch } from '../../src/patch/patchApplier';

// Playwright imports (in a real project, from @playwright/test)
// import { test, expect, Page } from '@playwright/test';

/**
 * EXAMPLE: Basic usage with withHealing()
 *
 * This example shows how healing wraps individual actions,
 * NOT the entire test.
 */
async function exampleBasicUsage(page: any /* Page */) {
  const config = loadConfig();
  const historyStore = new HistoryStore(config.historyFilePath);
  const engine = new HealingEngine(historyStore);
  const hp = withHealing(page, engine, { verbose: true });

  // Per-action healing: each call is independently healed
  await hp.click('#login-button');             // heals if #login-button changes
  await hp.fill('#username', 'testuser');      // heals if #username changes
  await hp.fill('#password', 'testpass');      // heals if #password changes
  await hp.click('button[type="submit"]');     // heals if submit button changes

  // After the test, you can inspect what was healed
  console.log(`Failures encountered: ${hp.failures.length}`);
  for (const failure of hp.failures) {
    console.log(`  Original: ${failure.originalLocator}`);
    console.log(`  Healed:   ${failure.healingResult?.healedLocator ?? 'not healed'}`);
    console.log(`  Strategy: ${failure.healingResult?.strategyUsed ?? 'N/A'}`);
  }
}

/**
 * EXAMPLE: With auto-apply enabled
 *
 * When AUTO_HEAL_APPLY=true, successful heals are patched back
 * into the test file (with backup and diff generation).
 */
async function exampleWithAutoApply(page: any /* Page */) {
  const config = loadConfig({ autoApply: true, verbose: true });
  const historyStore = new HistoryStore(config.historyFilePath);
  const engine = new HealingEngine(historyStore);
  const hp = withHealing(page, engine, { verbose: true });

  await hp.click('#old-selector-that-changed');

  // After healing, optionally apply patches
  for (const failure of hp.failures) {
    if (failure.healingResult?.success) {
      const result = applyPatch(failure, config);
      if (result.applied) {
        console.log(`Patch applied! Backup at: ${result.backupPath}`);
        console.log(`Diff at: ${result.diff?.diffPath}`);
      } else {
        console.log(`Patch skipped: ${result.skipReason}`);
      }
    }
  }
}

/**
 * EXAMPLE: Generating reports after a test run
 */
async function exampleReporting(hp: HealingPage) {
  const config = loadConfig();

  // JSON report from live test contexts
  const jsonReporter = new JsonReporter();
  jsonReporter.generateFromContexts(hp.failures, '.auto-heal/reports/report.json');

  // HTML report from live test contexts
  const htmlReporter = new HtmlReporter();
  htmlReporter.generateFromContexts(hp.failures, '.auto-heal/reports/report.html');
}

// ─── Playwright test integration example ─────────────────────────
//
// test('login flow with auto-healing', async ({ page }) => {
//   const config = loadConfig();
//   const historyStore = new HistoryStore(config.historyFilePath);
//   const engine = new HealingEngine(historyStore);
//   const hp = withHealing(page, engine, { verbose: true });
//
//   await page.goto('https://example.com/login');
//
//   // These actions auto-heal if selectors break:
//   await hp.fill('#email-input', 'user@example.com');
//   await hp.fill('#password-input', 'secretpass');
//   await hp.click('#login-btn');
//
//   // Assertions are NOT healed (by design):
//   // expect(await page.locator('.welcome').textContent()).toBe('Welcome!');
//
//   // Generate reports
//   if (hp.failures.length > 0) {
//     const jsonReporter = new JsonReporter();
//     jsonReporter.generateFromContexts(hp.failures, '.auto-heal/reports/login-report.json');
//   }
// });

export { exampleBasicUsage, exampleWithAutoApply, exampleReporting };
