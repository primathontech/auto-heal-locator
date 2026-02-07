/**
 * scaffold/initCommand.ts
 *
 * Single CLI command that scaffolds everything needed to integrate
 * auto-heal-locators into any Playwright project.
 *
 * Usage:
 *   npx auto-heal-locators init
 *   npx auto-heal-locators init --name "My Project" --port 5050 --no-register
 *
 * What it does:
 *   1. Creates .auto-heal/ directory
 *   2. Writes healingSetup.js
 *   3. Writes healingFixture.js
 *   4. Patches package.json with helper scripts
 *   5. Registers project in global registry
 *   6. Prints "what to do next" guide
 */

import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';
import {
  getHealingSetupTemplate,
  getHealingFixtureTemplate,
  getPackageJsonPatch,
  getPlaywrightConfigPatch,
  HealingSetupConfig,
} from './templates';
import { registerProject } from '../registry/projectRegistry';

// ── Types ─────────────────────────────────────────────────────────

export interface InitOptions {
  /** Project name (default: folder name) */
  name?: string;
  /** Dashboard port (default: 4040) */
  port?: number;
  /** Skip interactive prompts */
  yes?: boolean;
  /** Skip project registration */
  noRegister?: boolean;
  /** Custom target directory (default: cwd) */
  dir?: string;
}

interface InitResult {
  projectDir: string;
  projectName: string;
  filesCreated: string[];
  filesModified: string[];
  registered: boolean;
}

// ── Colors (ANSI) ────────────────────────────────────────────────

const color = {
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  blue: (s: string) => `\x1b[34m${s}\x1b[0m`,
  yellow: (s: string) => `\x1b[33m${s}\x1b[0m`,
  cyan: (s: string) => `\x1b[36m${s}\x1b[0m`,
  dim: (s: string) => `\x1b[2m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
};

// ── Interactive prompts ──────────────────────────────────────────

async function prompt(question: string, defaultValue: string): Promise<string> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  return new Promise((resolve) => {
    const displayDefault = defaultValue ? ` ${color.dim(`(${defaultValue})`)}` : '';
    rl.question(`  ${question}${displayDefault}: `, (answer: string) => {
      rl.close();
      resolve(answer.trim() || defaultValue);
    });
  });
}

async function confirm(question: string, defaultYes = true): Promise<boolean> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  const hint = defaultYes ? 'Y/n' : 'y/N';
  return new Promise((resolve) => {
    rl.question(`  ${question} ${color.dim(`(${hint})`)}: `, (answer: string) => {
      rl.close();
      const val = answer.trim().toLowerCase();
      if (val === '') resolve(defaultYes);
      else resolve(val === 'y' || val === 'yes');
    });
  });
}

// ── Init Logic ───────────────────────────────────────────────────

export async function runInit(options: InitOptions = {}): Promise<void> {
  const projectDir = path.resolve(options.dir || process.cwd());
  const folderName = path.basename(projectDir);

  console.log('');
  console.log(`  ${color.bold('Auto-Heal Locators')} ${color.dim('— Project Setup')}`);
  console.log(`  ${color.dim('─'.repeat(45))}`);
  console.log('');

  // Check if already initialized
  const autoHealDir = path.join(projectDir, '.auto-heal');
  if (fs.existsSync(autoHealDir)) {
    console.log(`  ${color.yellow('!')} .auto-heal/ directory already exists.`);
    if (!options.yes) {
      const proceed = await confirm('Overwrite existing files?', false);
      if (!proceed) {
        console.log('  Aborted.');
        return;
      }
    }
    console.log('');
  }

  // Gather configuration
  let projectName: string;
  let dashboardPort: number;
  let autoApply: boolean;
  let shouldRegister: boolean;

  if (options.yes) {
    // Non-interactive mode
    projectName = options.name || folderName;
    dashboardPort = options.port || 4040;
    autoApply = true;
    shouldRegister = !options.noRegister;
  } else {
    // Interactive mode
    projectName = await prompt('Project name', options.name || folderName);
    const portStr = await prompt('Dashboard port', String(options.port || 4040));
    dashboardPort = parseInt(portStr, 10) || 4040;
    autoApply = await confirm('Auto-apply healed locators to source?', true);
    shouldRegister = options.noRegister ? false : await confirm('Register in global project registry?', true);
    console.log('');
  }

  console.log(`  ${color.blue('>')} Setting up auto-heal for ${color.bold(projectName)}...`);
  console.log('');

  const result: InitResult = {
    projectDir,
    projectName,
    filesCreated: [],
    filesModified: [],
    registered: false,
  };

  // Step 1: Create .auto-heal/ directory
  if (!fs.existsSync(autoHealDir)) {
    fs.mkdirSync(autoHealDir, { recursive: true });
  }
  const reportsDir = path.join(autoHealDir, 'reports');
  if (!fs.existsSync(reportsDir)) {
    fs.mkdirSync(reportsDir, { recursive: true });
  }
  console.log(`  ${color.green('✓')} Created .auto-heal/ directory`);
  result.filesCreated.push('.auto-heal/', '.auto-heal/reports/');

  // Step 2: Write healingSetup.js
  const setupConfig: HealingSetupConfig = {
    projectRoot: '.',
    autoHealEnabled: true,
    autoApplyPatches: autoApply,
    historyPath: '.auto-heal/history.json',
    modelPath: '.auto-heal/model.json',
    reportDir: '.auto-heal/reports',
    dashboardPort,
  };

  const setupPath = path.join(projectDir, 'healingSetup.js');
  fs.writeFileSync(setupPath, getHealingSetupTemplate(setupConfig), 'utf-8');
  console.log(`  ${color.green('✓')} Created healingSetup.js`);
  result.filesCreated.push('healingSetup.js');

  // Step 3: Write healingFixture.js
  const fixturePath = path.join(projectDir, 'healingFixture.js');
  fs.writeFileSync(fixturePath, getHealingFixtureTemplate(), 'utf-8');
  console.log(`  ${color.green('✓')} Created healingFixture.js`);
  result.filesCreated.push('healingFixture.js');

  // Step 4: Write .gitignore additions
  const gitignorePath = path.join(projectDir, '.gitignore');
  const gitignoreAdditions = `
# Auto-Heal Locators
.auto-heal/history.json
.auto-heal/model.json
.auto-heal/reports/
.auto-heal/snapshots/
.auto-heal/checkpoints/
`;

  if (fs.existsSync(gitignorePath)) {
    const existing = fs.readFileSync(gitignorePath, 'utf-8');
    if (!existing.includes('.auto-heal/')) {
      fs.appendFileSync(gitignorePath, gitignoreAdditions, 'utf-8');
      console.log(`  ${color.green('✓')} Updated .gitignore`);
      result.filesModified.push('.gitignore');
    }
  } else {
    fs.writeFileSync(gitignorePath, gitignoreAdditions.trim() + '\n', 'utf-8');
    console.log(`  ${color.green('✓')} Created .gitignore`);
    result.filesCreated.push('.gitignore');
  }

  // Step 5: Patch package.json
  const pkgPath = path.join(projectDir, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
      const patch = getPackageJsonPatch();

      // Merge scripts (don't overwrite existing)
      if (!pkg.scripts) pkg.scripts = {};
      let scriptsAdded = 0;
      for (const [key, value] of Object.entries(patch.scripts)) {
        if (!pkg.scripts[key]) {
          pkg.scripts[key] = value;
          scriptsAdded++;
        }
      }

      // Add devDependencies
      if (!pkg.devDependencies) pkg.devDependencies = {};
      if (!pkg.devDependencies['auto-heal-locators'] && !pkg.dependencies?.['auto-heal-locators']) {
        pkg.devDependencies['auto-heal-locators'] = patch.devDependencies?.['auto-heal-locators'] || '^1.0.0';
      }

      fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf-8');
      console.log(`  ${color.green('✓')} Updated package.json (${scriptsAdded} scripts added)`);
      result.filesModified.push('package.json');
    } catch {
      console.log(`  ${color.yellow('!')} Could not parse package.json — skipping`);
    }
  } else {
    console.log(`  ${color.yellow('!')} No package.json found — skipping script injection`);
  }

  // Step 6: Write playwright config patch reference
  const configRefPath = path.join(autoHealDir, 'playwright-config-patch.js');
  fs.writeFileSync(configRefPath, getPlaywrightConfigPatch(), 'utf-8');
  console.log(`  ${color.green('✓')} Created .auto-heal/playwright-config-patch.js (reference)`);
  result.filesCreated.push('.auto-heal/playwright-config-patch.js');

  // Step 7: Register project
  if (shouldRegister) {
    try {
      const project = registerProject(projectDir, projectName);
      result.registered = true;
      console.log(`  ${color.green('✓')} Registered project: ${color.cyan(project.id)}`);
    } catch (err) {
      console.log(`  ${color.yellow('!')} Could not register project: ${(err as Error).message}`);
    }
  }

  // Step 8: Print summary
  console.log('');
  console.log(`  ${color.dim('─'.repeat(45))}`);
  console.log(`  ${color.green('✓')} ${color.bold('Setup complete!')}`);
  console.log('');
  console.log(`  ${color.bold('Files created:')}`);
  for (const f of result.filesCreated) {
    console.log(`    ${color.dim('+')} ${f}`);
  }
  if (result.filesModified.length > 0) {
    console.log(`  ${color.bold('Files modified:')}`);
    for (const f of result.filesModified) {
      console.log(`    ${color.dim('~')} ${f}`);
    }
  }

  // Print "What to do next"
  console.log('');
  console.log(`  ${color.bold('What to do next:')}`);
  console.log('');
  console.log(`  ${color.cyan('1.')} Update your test imports to use the healing fixture:`);
  console.log(`     ${color.dim("// Before: const { test } = require('@playwright/test');")}`);
  console.log(`     ${color.green("// After:  const { test } = require('./healingFixture');")}`);
  console.log('');
  console.log(`  ${color.cyan('2.')} Run your tests with healing enabled:`);
  console.log(`     ${color.green('npm run test:heal')}`);
  console.log('');
  console.log(`  ${color.cyan('3.')} Open the dashboard to see healing activity:`);
  console.log(`     ${color.green('npm run heal:dashboard')}`);
  console.log(`     ${color.dim(`→ http://localhost:${dashboardPort}`)}`);
  console.log('');
  console.log(`  ${color.cyan('4.')} (Optional) Run the fragility analyzer on your tests:`);
  console.log(`     ${color.green('npm run heal:analyze')}`);
  console.log('');

  if (autoApply) {
    console.log(`  ${color.dim('Auto-apply is ON — healed locators will be written back to source files.')}`);
  } else {
    console.log(`  ${color.dim('Auto-apply is OFF — run with AUTO_HEAL_APPLY=true to auto-patch source files.')}`);
  }
  console.log('');
}
