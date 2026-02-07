/**
 * patchApplier.ts
 *
 * Safely applies healed locator patches to test files.
 *
 * AUTO-APPLY SAFETY RULES:
 *  1. Healed locator works immediately           ✓ (verified by engine)
 *  2. AND passes one retry                       ✓ (verified by engine)
 *  3. Original test file is backed up             ✓ (this module)
 *  4. A .diff or .patch file is generated         ✓ (via diffGenerator)
 *  5. Feature is gated behind AUTO_HEAL_APPLY=true ✓ (checked here)
 *
 *  If ANY condition fails → DO NOT APPLY PATCH
 */

import * as fs from 'fs';
import * as path from 'path';
import { FailureContext } from '../context/failureContext';
import { generateDiff, DiffResult } from './diffGenerator';
import { AutoHealConfig } from '../config/defaultConfig';

/**
 * Result of a patch application attempt.
 */
export interface PatchResult {
  /** Whether the patch was applied */
  applied: boolean;
  /** Reason the patch was skipped (if not applied) */
  skipReason?: string;
  /** Path to the backup file */
  backupPath?: string;
  /** The diff result */
  diff?: DiffResult;
}

/**
 * Apply a healed locator patch to a test file.
 *
 * This function enforces ALL safety rules before patching.
 */
export function applyPatch(
  ctx: FailureContext,
  config: AutoHealConfig
): PatchResult {
  // ── Safety Gate 5: AUTO_HEAL_APPLY must be true ──
  if (!config.autoApply) {
    return {
      applied: false,
      skipReason: 'Auto-apply is disabled (set AUTO_HEAL_APPLY=true to enable)',
    };
  }

  // ── Verify healing was successful ──
  if (!ctx.healingResult || !ctx.healingResult.success) {
    return {
      applied: false,
      skipReason: 'Healing was not successful',
    };
  }

  // ── Safety Gate 1+2: Healed locator must have passed retry ──
  if (ctx.healingResult.retryResult !== 'pass') {
    return {
      applied: false,
      skipReason: `Retry verification failed (result: ${ctx.healingResult.retryResult})`,
    };
  }

  const healedLocator = ctx.healingResult.healedLocator;
  if (!healedLocator) {
    return {
      applied: false,
      skipReason: 'No healed locator available',
    };
  }

  const testFile = ctx.sourceLocation.filePath;
  const lineNumber = ctx.sourceLocation.lineNumber;

  // Verify test file exists
  if (!fs.existsSync(testFile)) {
    return {
      applied: false,
      skipReason: `Test file not found: ${testFile}`,
    };
  }

  // ── Safety Gate 4: Generate .diff file first ──
  const diff = generateDiff(
    testFile,
    lineNumber,
    ctx.originalLocator,
    healedLocator,
    config.patchDir
  );

  if (!diff) {
    return {
      applied: false,
      skipReason: 'Could not generate diff (locator not found in test file)',
    };
  }

  // ── Safety Gate 3: Backup original file ──
  const backupPath = backupFile(testFile, config.backupDir);
  if (!backupPath) {
    return {
      applied: false,
      skipReason: 'Failed to create backup of test file',
      diff,
    };
  }

  // ── All safety checks passed — apply the patch ──
  try {
    const content = fs.readFileSync(testFile, 'utf-8');
    const lines = content.split('\n');

    // Find and replace (same logic as diffGenerator)
    let patched = false;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].includes(ctx.originalLocator)) {
        lines[i] = lines[i].replace(ctx.originalLocator, healedLocator);
        patched = true;
        break;
      }
    }

    if (!patched) {
      return {
        applied: false,
        skipReason: 'Could not find original locator in test file during patching',
        backupPath,
        diff,
      };
    }

    fs.writeFileSync(testFile, lines.join('\n'), 'utf-8');

    return {
      applied: true,
      backupPath,
      diff,
    };
  } catch (err) {
    // Restore from backup on failure
    try {
      fs.copyFileSync(backupPath, testFile);
    } catch {
      // Best effort restore
    }

    return {
      applied: false,
      skipReason: `Patch application failed: ${err}`,
      backupPath,
      diff,
    };
  }
}

/**
 * Create a backup of a test file.
 *
 * @returns Path to the backup file, or null on failure.
 */
function backupFile(testFile: string, backupDir: string): string | null {
  try {
    if (!fs.existsSync(backupDir)) {
      fs.mkdirSync(backupDir, { recursive: true });
    }

    const timestamp = Date.now().toString(36);
    const ext = path.extname(testFile);
    const base = path.basename(testFile, ext);
    const backupName = `${base}-${timestamp}${ext}.bak`;
    const backupPath = path.join(backupDir, backupName);

    fs.copyFileSync(testFile, backupPath);
    return backupPath;
  } catch (err) {
    console.warn(`[auto-heal] Failed to backup ${testFile}:`, err);
    return null;
  }
}

/**
 * Restore a test file from its backup.
 */
export function restoreFromBackup(
  testFile: string,
  backupPath: string
): boolean {
  try {
    if (!fs.existsSync(backupPath)) {
      console.warn(`[auto-heal] Backup not found: ${backupPath}`);
      return false;
    }
    fs.copyFileSync(backupPath, testFile);
    return true;
  } catch (err) {
    console.warn(`[auto-heal] Failed to restore ${testFile} from backup:`, err);
    return false;
  }
}
