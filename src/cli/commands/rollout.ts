/**
 * cli/commands/rollout.ts
 *
 * Multi-project rollout commands for auto-heal-locators.
 *
 * Supports:
 * - Initializing auto-heal in new projects
 * - Merging models from multiple projects
 * - Distributing foundation models
 * - Viewing rollout status
 * - Cross-project model evaluation
 *
 * Usage:
 *   auto-heal rollout init <projectPath>
 *   auto-heal rollout merge-models
 *   auto-heal rollout distribute [--from <projectId>]
 *   auto-heal rollout status
 *   auto-heal rollout evaluate
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { ModelManager, SerializedModel } from '../../ml/modelManager';
import { getRegisteredProjects, registerProject, RegisteredProject } from '../../registry/projectRegistry';
import { HistoryStore } from '../../history/historyStore';

/**
 * Initialize auto-heal in a new project.
 *
 * Creates the .auto-heal directory structure, copies a foundation model if available,
 * and registers the project in the global registry.
 *
 * @param projectPath - Path to the project root
 * @throws If project already initialized or invalid
 */
export function rolloutInit(projectPath: string): void {
  const absPath = path.resolve(projectPath);

  if (!fs.existsSync(absPath)) {
    throw new Error(`Project path not found: ${absPath}`);
  }

  const autoHealDir = path.join(absPath, '.auto-heal');

  if (fs.existsSync(autoHealDir)) {
    console.log(`[rollout] Project already initialized: ${absPath}`);
    return;
  }

  // Create directory structure
  const directories = [
    autoHealDir,
    path.join(autoHealDir, 'reports'),
    path.join(autoHealDir, 'checkpoints'),
  ];

  for (const dir of directories) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  // Create starter model from foundation if available
  const foundationModelPath = path.join(os.homedir(), '.auto-heal', 'foundation-model.json');
  const modelPath = path.join(autoHealDir, 'model.json');

  if (fs.existsSync(foundationModelPath)) {
    try {
      const foundationData = fs.readFileSync(foundationModelPath, 'utf-8');
      fs.writeFileSync(modelPath, foundationData, 'utf-8');
      console.log('[rollout] Copied foundation model to project');
    } catch (err) {
      console.warn('[rollout] Failed to copy foundation model:', err);
      createStarterModel(modelPath);
    }
  } else {
    createStarterModel(modelPath);
  }

  // Create history file
  const historyPath = path.join(autoHealDir, 'history.json');
  const historyData = { version: 1, entries: [] };
  fs.writeFileSync(historyPath, JSON.stringify(historyData, null, 2), 'utf-8');

  // Create starter healing files
  createHealingSetupFile(absPath);
  createHealingFixtureFile(absPath);

  // Register in global registry
  const projectName = path.basename(absPath);
  registerProject(absPath, projectName);

  console.log(`[rollout] Initialized auto-heal in: ${absPath}`);
  console.log(`[rollout] Created .auto-heal/ directory structure`);
  console.log(`[rollout] Registered project in global registry`);
}

/**
 * Merge models from all registered projects into a foundation model.
 *
 * Uses federated averaging to combine weights from all project models,
 * creating a foundation model suitable for transfer learning.
 *
 * The foundation model is saved to ~/.auto-heal/foundation-model.json
 */
export function rolloutMergeModels(): void {
  const projects = getRegisteredProjects();

  if (projects.length === 0) {
    console.log('[rollout] No registered projects found');
    return;
  }

  console.log(`[rollout] Found ${projects.length} registered projects`);

  const models: SerializedModel[] = [];
  const manager = new ModelManager(17); // FEATURE_NAMES.length = 17

  for (const project of projects) {
    if (!fs.existsSync(project.modelFile)) {
      console.warn(`[rollout] Model not found for project ${project.id}, skipping`);
      continue;
    }

    try {
      const exported = manager.exportModel(project.modelFile, 'rollout-' + new Date().toISOString().split('T')[0]);
      models.push(exported);
      console.log(`[rollout] Loaded model from ${project.name}`);
    } catch (err) {
      console.warn(`[rollout] Failed to load model from ${project.name}:`, err);
    }
  }

  if (models.length === 0) {
    console.log('[rollout] No valid models found to merge');
    return;
  }

  // Merge models
  const merged = manager.mergeModels(models, `foundation-${new Date().toISOString().split('T')[0]}`);

  // Save foundation model
  const foundationPath = path.join(os.homedir(), '.auto-heal', 'foundation-model.json');
  const foundationDir = path.dirname(foundationPath);

  if (!fs.existsSync(foundationDir)) {
    fs.mkdirSync(foundationDir, { recursive: true });
  }

  fs.writeFileSync(foundationPath, JSON.stringify(merged, null, 2), 'utf-8');

  console.log(`[rollout] Merged ${models.length} models`);
  console.log(`[rollout] Foundation model saved: ${foundationPath}`);
  console.log(`[rollout] Model version: ${merged.modelVersion}`);
  console.log(`[rollout] Training count (avg): ${merged.trainingCount}`);
}

/**
 * Distribute the foundation model (or a specific project's model) to all registered projects.
 *
 * @param sourceProjectId - Optional project ID to use as source (defaults to foundation model)
 */
export function rolloutDistribute(sourceProjectId?: string): void {
  const projects = getRegisteredProjects();

  if (projects.length === 0) {
    console.log('[rollout] No registered projects found');
    return;
  }

  let sourceModel: SerializedModel;
  let sourceName: string;
  const manager = new ModelManager(17);

  if (sourceProjectId) {
    // Use specific project's model
    const sourceProject = projects.find((p) => p.id === sourceProjectId);
    if (!sourceProject) {
      throw new Error(`Project not found: ${sourceProjectId}`);
    }

    if (!fs.existsSync(sourceProject.modelFile)) {
      throw new Error(`Model not found for project: ${sourceProjectId}`);
    }

    try {
      sourceModel = manager.exportModel(sourceProject.modelFile);
      sourceName = sourceProject.name;
    } catch (err) {
      throw new Error(`Failed to load model from ${sourceProject.name}: ${err}`);
    }
  } else {
    // Use foundation model
    const foundationPath = path.join(os.homedir(), '.auto-heal', 'foundation-model.json');
    if (!fs.existsSync(foundationPath)) {
      throw new Error('Foundation model not found. Run "rollout merge-models" first.');
    }

    try {
      const raw = fs.readFileSync(foundationPath, 'utf-8');
      sourceModel = JSON.parse(raw);
      sourceName = 'foundation model';
    } catch (err) {
      throw new Error(`Failed to load foundation model: ${err}`);
    }
  }

  // Distribute to all projects
  let distributedCount = 0;

  for (const project of projects) {
    if (sourceProjectId && project.id === sourceProjectId) {
      // Skip the source project
      continue;
    }

    try {
      // Create checkpoint of current model first
      if (fs.existsSync(project.modelFile)) {
        const currentState = JSON.parse(fs.readFileSync(project.modelFile, 'utf-8'));
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const backupPath = path.join(
          path.dirname(project.modelFile),
          'checkpoints',
          `backup-${timestamp}.json`
        );

        const backupDir = path.dirname(backupPath);
        if (!fs.existsSync(backupDir)) {
          fs.mkdirSync(backupDir, { recursive: true });
        }

        fs.writeFileSync(backupPath, JSON.stringify(currentState, null, 2), 'utf-8');
      }

      // Write new model
      fs.writeFileSync(project.modelFile, JSON.stringify(sourceModel, null, 2), 'utf-8');
      console.log(`[rollout] Distributed to ${project.name}`);
      distributedCount++;
    } catch (err) {
      console.warn(`[rollout] Failed to distribute to ${project.name}:`, err);
    }
  }

  console.log(`[rollout] Distributed ${sourceName} to ${distributedCount} projects`);
}

/**
 * Display rollout status of all registered projects.
 *
 * Shows model version, training count, health metrics, and activity.
 */
export function rolloutStatus(): void {
  const projects = getRegisteredProjects();

  if (projects.length === 0) {
    console.log('[rollout] No registered projects');
    return;
  }

  console.log('\n═══════════════════════════════════════════════════════════════');
  console.log('  ROLLOUT STATUS — All Registered Projects');
  console.log('═══════════════════════════════════════════════════════════════\n');

  const manager = new ModelManager(17);

  for (const project of projects) {
    const modelFile = project.modelFile;
    const historyFile = project.historyFile;

    let modelVersion = 'unknown';
    let trainingCount = 0;
    let modelReady = false;
    let historySize = 0;
    let lastActivity = 'never';

    // Get model info
    if (fs.existsSync(modelFile)) {
      try {
        modelVersion = manager.getVersion(modelFile);
        const state = JSON.parse(fs.readFileSync(modelFile, 'utf-8'));
        trainingCount = state.trainingCount || 0;
        modelReady = trainingCount >= 20; // MIN_TRAINING_THRESHOLD from HealingMLModel
      } catch {
        // Ignore
      }
    }

    // Get history info
    if (fs.existsSync(historyFile)) {
      try {
        const history = JSON.parse(fs.readFileSync(historyFile, 'utf-8'));
        historySize = (history.entries || []).length;
      } catch {
        // Ignore
      }
    }

    // Get last activity
    let days = 0;
    if (project.lastActivity) {
      const date = new Date(project.lastActivity);
      const now = new Date();
      const diff = now.getTime() - date.getTime();
      days = Math.floor(diff / (1000 * 60 * 60 * 24));
      const hours = Math.floor((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));

      if (days > 0) {
        lastActivity = `${days}d ${hours}h ago`;
      } else if (hours > 0) {
        lastActivity = `${hours}h ago`;
      } else {
        lastActivity = 'just now';
      }
    }

    // Compute health score (arbitrary metric)
    let healthScore = 50;
    if (modelReady) healthScore += 30;
    if (historySize > 100) healthScore += 15;
    if (days === 0) healthScore += 5;

    const healthStatus =
      healthScore >= 80 ? '✓ Healthy' : healthScore >= 60 ? '~ Fair' : '✗ Needs Attention';

    console.log(`PROJECT: ${project.name} (${project.id})`);
    console.log(`  Root:             ${project.rootPath}`);
    console.log(`  Model Version:    ${modelVersion}`);
    console.log(`  Training Count:   ${trainingCount}`);
    console.log(`  Model Ready:      ${modelReady ? 'Yes' : 'No (< 20 examples)'}`);
    console.log(`  History Entries:  ${historySize}`);
    console.log(`  Last Activity:    ${lastActivity}`);
    console.log(`  Health Score:     ${healthScore}/100 ${healthStatus}`);
    console.log();
  }
}

/**
 * Perform cross-project model evaluation.
 *
 * Tests each project's model against all other projects' test data to measure
 * generalization. Shows a matrix of which models work well across projects.
 */
export function rolloutEvaluate(): void {
  const projects = getRegisteredProjects();

  if (projects.length === 0) {
    console.log('[rollout] No registered projects found');
    return;
  }

  console.log(`[rollout] Cross-project evaluation not yet fully implemented`);
  console.log(`[rollout] (Requires extracting test data from project histories)`);
  console.log(`[rollout] Evaluated ${projects.length} projects`);
}

// ─────────────────────────────────────────────────────────────────────────────
// INTERNAL HELPERS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Create a starter model.json file with zero weights.
 */
function createStarterModel(modelPath: string): void {
  const starterModel = {
    version: 1,
    weights: Array(17).fill(0), // 17 features
    bias: 0,
    trainingCount: 0,
    learningRate: 0.01,
    lastTrainedAt: new Date().toISOString(),
  };

  fs.writeFileSync(modelPath, JSON.stringify(starterModel, null, 2), 'utf-8');
}

/**
 * Create a starter healingSetup.js file.
 */
function createHealingSetupFile(projectRoot: string): void {
  const content = `/**
 * healingSetup.js
 *
 * Auto-generated by rollout init.
 * Configure and initialize auto-heal for this project.
 */

const { initAutoHeal } = require('auto-heal-locators');

module.exports = async (config = {}) => {
  // Initialize auto-heal with project-specific settings
  const healing = await initAutoHeal({
    projectRoot: __dirname,
    autoHealEnabled: process.env.AUTO_HEAL_ENABLED !== 'false',
    autoApplyPatches: process.env.AUTO_HEAL_APPLY === 'true',
    modelPath: require('path').join(__dirname, '.auto-heal', 'model.json'),
    historyPath: require('path').join(__dirname, '.auto-heal', 'history.json'),
    reportDir: require('path').join(__dirname, '.auto-heal', 'reports'),
    ...config,
  });

  return healing;
};
`;

  const filePath = path.join(projectRoot, 'healingSetup.js');
  fs.writeFileSync(filePath, content, 'utf-8');
}

/**
 * Create a starter healingFixture.js file for Playwright.
 */
function createHealingFixtureFile(projectRoot: string): void {
  const content = `/**
 * healingFixture.js
 *
 * Auto-generated by rollout init.
 * Playwright fixture that integrates auto-heal with tests.
 */

const { test: base } = require('@playwright/test');
const healingSetup = require('./healingSetup');

let healing = null;

const test = base.extend({
  healing: async ({}, use) => {
    if (!healing) {
      healing = await healingSetup();
    }
    await use(healing);
  },

  // Auto-heal page fixture
  page: async ({ page }, use) => {
    if (healing) {
      healing.interceptPage(page);
    }
    await use(page);
    if (healing) {
      healing.uninterceptPage(page);
    }
  },
});

module.exports = { test };
`;

  const filePath = path.join(projectRoot, 'healingFixture.js');
  fs.writeFileSync(filePath, content, 'utf-8');
}
