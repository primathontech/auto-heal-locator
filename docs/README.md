# auto-heal-locators

**Phase-1** — Auto-healing locator system for Playwright.

## What This Tool Does

`auto-heal-locators` detects Playwright locator resolution failures and automatically generates alternative locators so your tests keep running when the DOM changes.

**Core capabilities:**

- **Detects locator failures** — Classifies errors to distinguish healable locator issues from non-healable assertion/API failures
- **Generates alternative locators** — Uses CSS-based and text-based strategies to find replacement selectors from the live DOM
- **Safely auto-applies patches** — Behind a safety gate (`AUTO_HEAL_APPLY=true`), writes healed locators back into test files with full backup and diff generation
- **Stores healing history** — File-based JSON store ranks past successful heals for faster future resolution
- **Produces reports** — JSON and HTML reports with test file, line number, original/healed locators, strategy, and retry results

**Healing is per-action, not per-test:**

```typescript
// Correct — each action is independently healed
await hp.click('#submit-btn');
await hp.fill('#email', 'user@example.com');

// Incorrect — this tool does NOT heal entire tests
// healTest(myTestFunction);
```

## What This Tool Does NOT Do

The following are explicitly out of scope for Phase-1:

- **No Cypress support** — Playwright only
- **No Selenium support** — Playwright only
- **No VS Code extension** — CLI-driven only
- **No ML / AI model training** — Simple success-count ranking only
- **No cross-repo patching** — Single repository only
- **No storefront logic** — Framework-agnostic healing engine
- **No test orchestration** — Integrates with existing Playwright test runner
- **No prediction** — Ranks by past success count and similarity score only

## Healing Trigger Rules

Healing triggers **ONLY** for locator resolution failures:

| Triggers Healing | Error Pattern |
|:--|:--|
| Yes | `locator not found` |
| Yes | `timeout waiting for selector` |
| Yes | `strict mode violation` |
| **No** | Assertion mismatches (`expect(...).toBe(...)`) |
| **No** | Text/value mismatches |
| **No** | API/network failures |
| **No** | Visibility checks on resolved locators |

## Installation

```bash
npm install auto-heal-locators
# Requires @playwright/test as a peer dependency
```

## Quick Start

```typescript
import { withHealing } from 'auto-heal-locators/adapter/playwrightAdapter';
import { HealingEngine } from 'auto-heal-locators/engine/healingEngine';
import { HistoryStore } from 'auto-heal-locators/history/historyStore';
import { loadConfig } from 'auto-heal-locators/config/defaultConfig';

test('login flow', async ({ page }) => {
  const config = loadConfig();
  const store = new HistoryStore(config.historyFilePath);
  const engine = new HealingEngine(store);
  const hp = withHealing(page, engine, { verbose: true });

  await page.goto('https://example.com/login');

  // These auto-heal if selectors break:
  await hp.fill('#email', 'user@example.com');
  await hp.fill('#password', 'secret');
  await hp.click('#login-btn');
});
```

## How to Enable Auto-Apply

Auto-apply writes healed locators back into your test files. It is **disabled by default** and requires all 5 safety conditions:

1. Healed locator resolves immediately
2. Healed locator passes one retry
3. Original test file is backed up (`.bak`)
4. A `.diff` file is generated
5. `AUTO_HEAL_APPLY=true` environment variable is set

**Enable auto-apply:**

```bash
AUTO_HEAL_APPLY=true npx playwright test
```

**Or in your config:**

```typescript
const config = loadConfig({ autoApply: true });
```

If any safety condition fails, the patch is **not applied** and the failure is logged in the report.

## CLI Usage

```bash
# Run tests with healing
auto-heal run tests/login.spec.ts

# Run with verbose logging
auto-heal run tests/login.spec.ts --verbose

# Run with auto-apply enabled
AUTO_HEAL_APPLY=true auto-heal run tests/login.spec.ts

# Generate reports from history
auto-heal report

# View healing history
auto-heal history

# Clear history
auto-heal clear-history
```

## Reports

Reports are generated as JSON and HTML in `.auto-heal/reports/`.

Each report entry includes:

- Test file path
- Line number
- Action (click, fill, etc.)
- Original locator
- Healed locator
- Strategy used
- Applied / Skipped
- Retry result (pass/fail)
- Timestamp

## Configuration

| Option | Env Variable | Default | Description |
|:--|:--|:--|:--|
| `enabled` | `AUTO_HEAL_ENABLED` | `true` | Enable healing |
| `autoApply` | `AUTO_HEAL_APPLY` | `false` | Enable auto-patching |
| `verbose` | `AUTO_HEAL_VERBOSE` | `false` | Verbose logging |
| `locatorTimeout` | `AUTO_HEAL_TIMEOUT` | `5000` | Locator timeout (ms) |
| `maxCandidates` | `AUTO_HEAL_MAX_CANDIDATES` | `10` | Max candidates per failure |
| `historyFilePath` | `AUTO_HEAL_HISTORY_PATH` | `.auto-heal/history.json` | History file path |
| `reportDir` | `AUTO_HEAL_REPORT_DIR` | `.auto-heal/reports` | Report output directory |

## Project Structure

```
auto-heal-locators/
├── src/
│   ├── adapter/playwrightAdapter.ts    — withHealing() page wrapper
│   ├── engine/
│   │   ├── healingEngine.ts            — Core healing orchestrator
│   │   ├── locatorStrategies.ts        — CSS + text candidate generators
│   │   └── failureClassifier.ts        — Healable vs non-healable classifier
│   ├── context/failureContext.ts        — Failure context data structures
│   ├── history/historyStore.ts          — File-based JSON history
│   ├── patch/
│   │   ├── patchApplier.ts             — Safe auto-apply with backup
│   │   └── diffGenerator.ts            — Unified diff generation
│   ├── report/
│   │   ├── jsonReporter.ts             — JSON report generation
│   │   └── htmlReporter.ts             — HTML report generation
│   ├── cli/index.ts                     — CLI entry point
│   └── config/defaultConfig.ts          — Configuration management
├── examples/playwright/sample.spec.ts   — Example Playwright integration
├── docs/README.md                       — This file
├── package.json
└── tsconfig.json
```

## Phase-2 TODO (Not Implemented)

The following are planned for future phases:

- [ ] Cypress adapter
- [ ] Selenium adapter
- [ ] VS Code extension for inline healing suggestions
- [ ] ML-based locator prediction model
- [ ] Cross-repo healing patterns
- [ ] Healenium integration as suggestion provider
- [ ] XPath locator strategy
- [ ] Attribute-combination strategy
- [ ] Visual regression-aware healing
- [ ] CI/CD pipeline integration
- [ ] Healing confidence dashboard
- [ ] Parallel test run support
- [ ] Custom strategy plugin API
