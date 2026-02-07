#!/usr/bin/env node

/**
 * cli/index.ts
 *
 * CLI entry point for auto-heal-locators.
 *
 * Commands:
 *   init             — Initialize auto-heal in the current project (one-command setup)
 *   run <testFile>   — Run a Playwright test with healing enabled
 *   report           — Generate reports from healing history
 *   history          — Show healing history
 *   clear-history    — Clear healing history
 *   dashboard        — Start the self-hosted web dashboard
 *   register         — Register current project in global registry
 *   unregister       — Remove current project from registry
 *   projects         — List all registered projects
 *   analyze          — Analyze test files for fragile locators
 */

import * as path from 'path';
import * as fs from 'fs';
import { loadConfig, AutoHealConfig } from '../config/defaultConfig';
import { HistoryStore } from '../history/historyStore';
import { JsonReporter } from '../report/jsonReporter';
import { HtmlReporter } from '../report/htmlReporter';
import { startDashboard } from '../dashboard/server/dashboardServer';
import {
  registerProject,
  unregisterProject,
  getRegisteredProjects,
  findProject,
} from '../registry/projectRegistry';
import {
  analyzeFiles,
  findTestFiles,
  formatReport,
} from '../analysis/fragilityAnalyzer';
import { runInit } from '../scaffold/initCommand';

/**
 * Parse CLI arguments into a command and flags.
 */
function parseArgs(argv: string[]): {
  command: string;
  args: string[];
  flags: Record<string, string | boolean>;
} {
  const args: string[] = [];
  const flags: Record<string, string | boolean> = {};
  let command = 'help';

  const rawArgs = argv.slice(2);

  if (rawArgs.length > 0 && !rawArgs[0].startsWith('-')) {
    command = rawArgs[0];
    for (let i = 1; i < rawArgs.length; i++) {
      const arg = rawArgs[i];
      if (arg.startsWith('--')) {
        const eqIdx = arg.indexOf('=');
        if (eqIdx > -1) {
          flags[arg.substring(2, eqIdx)] = arg.substring(eqIdx + 1);
        } else if (i + 1 < rawArgs.length && !rawArgs[i + 1].startsWith('-')) {
          flags[arg.substring(2)] = rawArgs[++i];
        } else {
          flags[arg.substring(2)] = true;
        }
      } else {
        args.push(arg);
      }
    }
  }

  return { command, args, flags };
}

/**
 * Print usage information.
 */
function printHelp(): void {
  console.log(`
auto-heal-locators — Auto-Healing Locator Tool for Playwright

USAGE:
  auto-heal <command> [options]

COMMANDS:
  init                  Initialize auto-heal in the current project (one-command setup)
  dashboard             Start the self-hosted web dashboard (with project switcher)
  register [--name <n>] Register the current project in the global registry
  unregister            Remove the current project from the registry
  projects              List all registered projects
  analyze [dir]         Analyze test files for fragile locators
  run <testFile>        Run a Playwright test file with healing enabled
  report                Generate JSON + HTML reports from healing history
  history               Show healing history
  clear-history         Clear all healing history

OPTIONS:
  --verbose             Enable verbose logging
  --auto-apply          Enable auto-apply of patches (also set AUTO_HEAL_APPLY=true)
  --report-dir <dir>    Directory for report output
  --history-file <path> Path to history JSON file
  --timeout <ms>        Locator timeout in milliseconds
  --port <number>       Dashboard server port (default: 4040)
  --name <name>         Project name for register command
  --project <id>        Select a specific project for dashboard

ENVIRONMENT VARIABLES:
  AUTO_HEAL_APPLY=true      Enable auto-apply of patches
  AUTO_HEAL_ENABLED=false   Disable healing entirely
  AUTO_HEAL_VERBOSE=true    Verbose logging
  AUTO_HEAL_TIMEOUT=5000    Locator timeout (ms)
  AUTO_HEAL_HISTORY_PATH    Path to history file
  AUTO_HEAL_REPORT_DIR      Report output directory

EXAMPLES:
  auto-heal init
  auto-heal init --name "My App" --port 5050 --yes
  auto-heal dashboard
  auto-heal dashboard --port 5050
  auto-heal dashboard --project storefront-e2e-ui-automation
  auto-heal register --name "Storefront E2E"
  auto-heal unregister
  auto-heal projects
  auto-heal analyze tests/
  auto-heal analyze --dir merchants/
  auto-heal run tests/login.spec.ts
  auto-heal report --report-dir ./reports
  auto-heal history
  auto-heal clear-history
`);
}

/**
 * Build config from CLI flags.
 */
function buildConfig(flags: Record<string, string | boolean>): AutoHealConfig {
  const overrides: Partial<AutoHealConfig> = {};

  if (flags['verbose'] === true) overrides.verbose = true;
  if (flags['auto-apply'] === true) overrides.autoApply = true;
  if (typeof flags['report-dir'] === 'string') overrides.reportDir = flags['report-dir'];
  if (typeof flags['history-file'] === 'string') overrides.historyFilePath = flags['history-file'];
  if (typeof flags['timeout'] === 'string') {
    overrides.locatorTimeout = parseInt(flags['timeout'], 10);
  }

  return loadConfig(overrides);
}

/**
 * Run command: execute a Playwright test with healing.
 */
async function runCommand(testFile: string, config: AutoHealConfig): Promise<void> {
  const absPath = path.resolve(testFile);
  if (!fs.existsSync(absPath)) {
    console.error(`Error: Test file not found: ${absPath}`);
    process.exit(1);
  }

  console.log(`[auto-heal] Running test: ${absPath}`);
  console.log(`[auto-heal] Healing: ${config.enabled ? 'enabled' : 'disabled'}`);
  console.log(`[auto-heal] Auto-apply: ${config.autoApply ? 'enabled' : 'disabled'}`);
  console.log(`[auto-heal] History: ${config.historyFilePath}`);

  // Execute the test via Playwright's test runner
  const { execSync } = await import('child_process');

  const env: Record<string, string> = {
    ...process.env as Record<string, string>,
    AUTO_HEAL_ENABLED: String(config.enabled),
    AUTO_HEAL_APPLY: String(config.autoApply),
    AUTO_HEAL_VERBOSE: String(config.verbose),
    AUTO_HEAL_HISTORY_PATH: config.historyFilePath,
  };

  try {
    execSync(`npx playwright test "${absPath}"`, {
      stdio: 'inherit',
      env,
      cwd: process.cwd(),
    });
    console.log('[auto-heal] Test run completed.');
  } catch (err) {
    console.log('[auto-heal] Test run finished with failures (healing may have been attempted).');
  }

  // After test run, generate reports
  await generateReports(config);
}

/**
 * Generate reports from healing history.
 */
async function generateReports(config: AutoHealConfig): Promise<void> {
  const store = new HistoryStore(config.historyFilePath);
  const entries = store.getAllEntries();

  if (entries.length === 0) {
    console.log('[auto-heal] No healing history found. No reports generated.');
    return;
  }

  // Ensure report directory exists
  if (!fs.existsSync(config.reportDir)) {
    fs.mkdirSync(config.reportDir, { recursive: true });
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');

  // JSON report
  const jsonReporter = new JsonReporter();
  const jsonPath = path.join(config.reportDir, `heal-report-${timestamp}.json`);
  jsonReporter.generate(entries, jsonPath);
  console.log(`[auto-heal] JSON report: ${jsonPath}`);

  // HTML report
  const htmlReporter = new HtmlReporter();
  const htmlPath = path.join(config.reportDir, `heal-report-${timestamp}.html`);
  htmlReporter.generate(entries, htmlPath);
  console.log(`[auto-heal] HTML report: ${htmlPath}`);
}

/**
 * Display healing history.
 */
function showHistory(config: AutoHealConfig): void {
  const store = new HistoryStore(config.historyFilePath);
  const entries = store.getAllEntries();

  if (entries.length === 0) {
    console.log('[auto-heal] No healing history found.');
    return;
  }

  console.log(`[auto-heal] Healing History (${entries.length} entries):`);
  console.log('─'.repeat(80));

  for (const entry of entries) {
    console.log(`  Original:  ${entry.originalLocator}`);
    console.log(`  Healed:    ${entry.healedLocator}`);
    console.log(`  Strategy:  ${entry.strategy || 'unknown'}`);
    console.log(`  Success:   ${entry.successCount}  Failures: ${entry.failureCount}`);
    console.log(`  Last Used: ${entry.lastUsed}`);
    console.log('─'.repeat(80));
  }
}

/**
 * Clear healing history.
 */
function clearHistory(config: AutoHealConfig): void {
  const store = new HistoryStore(config.historyFilePath);
  store.clear();
  console.log('[auto-heal] History cleared.');
}

/**
 * Register the current project.
 */
function handleRegister(flags: Record<string, string | boolean>): void {
  const projectRoot = process.cwd();
  const name = typeof flags['name'] === 'string' ? flags['name'] : undefined;
  const project = registerProject(projectRoot, name);

  console.log('');
  console.log(`  ID:       ${project.id}`);
  console.log(`  Name:     ${project.name}`);
  console.log(`  Path:     ${project.rootPath}`);
  console.log(`  History:  ${project.historyFile}`);
  console.log(`  Reports:  ${project.reportDir}`);
  console.log('');
  console.log('  Run "auto-heal dashboard" from any directory to see all projects.');
}

/**
 * Unregister the current project.
 */
function handleUnregister(): void {
  unregisterProject(process.cwd());
}

/**
 * List all registered projects.
 */
function handleListProjects(): void {
  const projects = getRegisteredProjects();

  if (projects.length === 0) {
    console.log('[auto-heal] No projects registered yet.');
    console.log('  Run "auto-heal register" inside a project to register it.');
    return;
  }

  console.log(`[auto-heal] Registered Projects (${projects.length}):`);
  console.log('─'.repeat(80));

  for (const p of projects) {
    const hasHistory = fs.existsSync(p.historyFile);
    const historyEntries = hasHistory
      ? (() => {
          try {
            const data = JSON.parse(fs.readFileSync(p.historyFile, 'utf-8'));
            return data.entries?.length || 0;
          } catch { return 0; }
        })()
      : 0;

    console.log(`  ${p.name} (${p.id})`);
    console.log(`    Path:      ${p.rootPath}`);
    console.log(`    History:   ${historyEntries} entries ${hasHistory ? '✓' : '✗'}`);
    console.log(`    Registered: ${new Date(p.registeredAt).toLocaleDateString()}`);
    if (p.lastActivity) {
      console.log(`    Last active: ${new Date(p.lastActivity).toLocaleString()}`);
    }
    console.log('─'.repeat(80));
  }
}

/**
 * Analyze test files for fragile locators.
 */
function handleAnalyze(args: string[], flags: Record<string, string | boolean>): void {
  const dir = args[0] || (typeof flags['dir'] === 'string' ? flags['dir'] : process.cwd());
  const absDir = path.resolve(dir);

  console.log(`[auto-heal] Scanning for test files in: ${absDir}`);
  const testFiles = findTestFiles(absDir);

  if (testFiles.length === 0) {
    console.log('[auto-heal] No test files found (*.spec.* or *.test.*)');
    return;
  }

  console.log(`[auto-heal] Found ${testFiles.length} test file(s). Analyzing...`);
  const report = analyzeFiles(testFiles);
  console.log(formatReport(report));
}

// ─── Main ──────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const { command, args, flags } = parseArgs(process.argv);

  switch (command) {
    case 'init': {
      const initName = typeof flags['name'] === 'string' ? flags['name'] : undefined;
      const initPort = typeof flags['port'] === 'string' ? parseInt(flags['port'], 10) : undefined;
      await runInit({
        name: initName,
        port: initPort,
        yes: flags['yes'] === true || flags['y'] === true,
        noRegister: flags['no-register'] === true,
        dir: typeof flags['dir'] === 'string' ? flags['dir'] : undefined,
      });
      break;
    }

    case 'register':
      handleRegister(flags);
      break;

    case 'unregister':
      handleUnregister();
      break;

    case 'projects':
    case 'list':
      handleListProjects();
      break;

    case 'analyze':
      handleAnalyze(args, flags);
      break;

    case 'dashboard': {
      const port = typeof flags['port'] === 'string' ? parseInt(flags['port'], 10) : 4040;
      const projectId = typeof flags['project'] === 'string' ? flags['project'] : undefined;

      // Collect projects for multi-project dashboard
      const registeredProjects = getRegisteredProjects();

      if (registeredProjects.length === 0) {
        // No projects registered — fall back to current directory or --history-file
        const config = buildConfig(flags);
        console.log('[auto-heal] No projects registered. Using current directory.');
        console.log('[auto-heal] Tip: Run "auto-heal register" inside your projects to enable multi-project support.');
        startDashboard({
          port,
          historyPath: config.historyFilePath,
          modelPath: path.join(path.dirname(config.historyFilePath), 'model.json'),
          reportDir: config.reportDir,
        });
      } else {
        // Multi-project dashboard
        console.log(`[auto-heal] Found ${registeredProjects.length} registered project(s).`);
        startDashboard({
          port,
          projects: registeredProjects,
          defaultProject: projectId,
          // Fallback paths (used if no project is selected)
          historyPath: registeredProjects[0].historyFile,
          modelPath: registeredProjects[0].modelFile,
          reportDir: registeredProjects[0].reportDir,
        });
      }
      break;
    }

    case 'run': {
      const config = buildConfig(flags);
      if (args.length === 0) {
        console.error('Error: Please provide a test file. Usage: auto-heal run <testFile>');
        process.exit(1);
      }
      await runCommand(args[0], config);
      break;
    }

    case 'report': {
      const config = buildConfig(flags);
      await generateReports(config);
      break;
    }

    case 'history': {
      const config = buildConfig(flags);
      showHistory(config);
      break;
    }

    case 'clear-history': {
      const config = buildConfig(flags);
      clearHistory(config);
      break;
    }

    case 'help':
    default:
      printHelp();
      break;
  }
}

main().catch((err) => {
  console.error('[auto-heal] Fatal error:', err);
  process.exit(1);
});
