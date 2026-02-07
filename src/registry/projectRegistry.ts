/**
 * projectRegistry.ts
 *
 * Global project registry stored at ~/.auto-heal/projects.json.
 * Allows multiple projects to register themselves so the dashboard
 * can display healing data from any registered project.
 *
 * CLI commands:
 *   auto-heal register    — Register the current project
 *   auto-heal unregister  — Remove the current project
 *   auto-heal projects    — List all registered projects
 *   auto-heal dashboard   — Launch dashboard with project switcher
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

/**
 * A registered project entry.
 */
export interface RegisteredProject {
  /** Unique slug (derived from directory name) */
  id: string;
  /** Human-readable project name */
  name: string;
  /** Absolute path to the project root */
  rootPath: string;
  /** Absolute path to the .auto-heal/history.json */
  historyFile: string;
  /** Absolute path to the .auto-heal/reports/ directory */
  reportDir: string;
  /** Absolute path to the .auto-heal/model.json (ML model) */
  modelFile: string;
  /** When the project was registered */
  registeredAt: string;
  /** When the project last ran tests with healing */
  lastActivity?: string;
}

/**
 * The global registry file structure.
 */
interface RegistryData {
  version: 1;
  projects: RegisteredProject[];
}

/**
 * Path to the global registry file.
 */
function getRegistryPath(): string {
  return path.join(os.homedir(), '.auto-heal', 'projects.json');
}

/**
 * Load the global registry from disk.
 */
export function loadRegistry(): RegistryData {
  const registryPath = getRegistryPath();
  try {
    if (fs.existsSync(registryPath)) {
      const raw = fs.readFileSync(registryPath, 'utf-8');
      const parsed = JSON.parse(raw) as RegistryData;
      if (parsed.version === 1 && Array.isArray(parsed.projects)) {
        return parsed;
      }
    }
  } catch (err) {
    console.warn(`[auto-heal] Failed to load registry from ${registryPath}:`, err);
  }
  return { version: 1, projects: [] };
}

/**
 * Save the global registry to disk.
 */
function saveRegistry(data: RegistryData): void {
  const registryPath = getRegistryPath();
  try {
    const dir = path.dirname(registryPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(registryPath, JSON.stringify(data, null, 2), 'utf-8');
  } catch (err) {
    console.error(`[auto-heal] Failed to save registry to ${registryPath}:`, err);
  }
}

/**
 * Generate a slug ID from a directory path.
 */
function generateId(dirPath: string): string {
  return path.basename(dirPath)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

/**
 * Register a project in the global registry.
 *
 * @param projectRoot - Absolute path to the project root
 * @param name - Optional human-readable name (defaults to directory name)
 * @returns The registered project entry
 */
export function registerProject(
  projectRoot: string,
  name?: string
): RegisteredProject {
  const absRoot = path.resolve(projectRoot);
  const id = generateId(absRoot);
  const registry = loadRegistry();

  // Check if already registered
  const existingIdx = registry.projects.findIndex(
    (p) => p.rootPath === absRoot || p.id === id
  );

  const project: RegisteredProject = {
    id,
    name: name || path.basename(absRoot),
    rootPath: absRoot,
    historyFile: path.join(absRoot, '.auto-heal', 'history.json'),
    reportDir: path.join(absRoot, '.auto-heal', 'reports'),
    modelFile: path.join(absRoot, '.auto-heal', 'model.json'),
    registeredAt: new Date().toISOString(),
  };

  if (existingIdx >= 0) {
    // Update existing entry (preserve lastActivity)
    const old = registry.projects[existingIdx];
    project.lastActivity = old.lastActivity;
    registry.projects[existingIdx] = project;
    console.log(`[auto-heal] Updated project: ${project.name} (${project.id})`);
  } else {
    registry.projects.push(project);
    console.log(`[auto-heal] Registered project: ${project.name} (${project.id})`);
  }

  saveRegistry(registry);
  return project;
}

/**
 * Unregister a project by its root path or ID.
 */
export function unregisterProject(projectRootOrId: string): boolean {
  const absRoot = path.resolve(projectRootOrId);
  const registry = loadRegistry();

  const initialLength = registry.projects.length;
  registry.projects = registry.projects.filter(
    (p) => p.rootPath !== absRoot && p.id !== projectRootOrId
  );

  if (registry.projects.length < initialLength) {
    saveRegistry(registry);
    console.log(`[auto-heal] Unregistered project: ${projectRootOrId}`);
    return true;
  }

  console.log(`[auto-heal] Project not found: ${projectRootOrId}`);
  return false;
}

/**
 * Get all registered projects.
 */
export function getRegisteredProjects(): RegisteredProject[] {
  return loadRegistry().projects;
}

/**
 * Find a project by ID.
 */
export function findProject(id: string): RegisteredProject | undefined {
  return loadRegistry().projects.find((p) => p.id === id);
}

/**
 * Update the lastActivity timestamp for a project.
 */
export function touchProject(projectRoot: string): void {
  const absRoot = path.resolve(projectRoot);
  const registry = loadRegistry();
  const project = registry.projects.find((p) => p.rootPath === absRoot);
  if (project) {
    project.lastActivity = new Date().toISOString();
    saveRegistry(registry);
  }
}

/**
 * Auto-register the current project if not already registered.
 * Called by healingSetup.js during init.
 */
export function autoRegister(projectRoot: string, name?: string): RegisteredProject {
  const absRoot = path.resolve(projectRoot);
  const registry = loadRegistry();
  const existing = registry.projects.find((p) => p.rootPath === absRoot);

  if (existing) {
    // Just touch the activity timestamp
    existing.lastActivity = new Date().toISOString();
    saveRegistry(registry);
    return existing;
  }

  // New project — register it
  return registerProject(absRoot, name);
}
