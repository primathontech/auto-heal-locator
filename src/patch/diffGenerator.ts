/**
 * diffGenerator.ts
 *
 * Generates unified diff / patch files showing the locator change
 * applied to a test file.
 */

import * as fs from 'fs';
import * as path from 'path';

/**
 * A diff result for a single locator replacement.
 */
export interface DiffResult {
  /** Path to the generated .diff file */
  diffPath: string;
  /** The unified diff content */
  diffContent: string;
  /** The test file that was diffed */
  testFile: string;
  /** Line number of the change */
  lineNumber: number;
  /** Original locator string */
  originalLocator: string;
  /** Replacement locator string */
  healedLocator: string;
}

/**
 * Generate a unified diff for a locator replacement in a test file.
 *
 * @param testFile - Path to the test file
 * @param lineNumber - Line number where the locator appears (1-based)
 * @param originalLocator - The original locator string to replace
 * @param healedLocator - The healed locator to replace with
 * @param outputDir - Directory to write the .diff file
 * @returns DiffResult or null if the locator wasn't found at the line
 */
export function generateDiff(
  testFile: string,
  lineNumber: number,
  originalLocator: string,
  healedLocator: string,
  outputDir: string
): DiffResult | null {
  // Read the original file
  let originalContent: string;
  try {
    originalContent = fs.readFileSync(testFile, 'utf-8');
  } catch (err) {
    console.warn(`[auto-heal] Cannot read test file for diff: ${testFile}`, err);
    return null;
  }

  const lines = originalContent.split('\n');

  // Verify the original locator exists around the specified line
  // Search in a range around lineNumber (±3 lines) to handle slight offsets
  const searchStart = Math.max(0, lineNumber - 4);
  const searchEnd = Math.min(lines.length - 1, lineNumber + 2);
  let targetLine = -1;

  for (let i = searchStart; i <= searchEnd; i++) {
    if (lines[i].includes(originalLocator)) {
      targetLine = i;
      break;
    }
  }

  // Broader search if not found in range
  if (targetLine === -1) {
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].includes(originalLocator)) {
        targetLine = i;
        break;
      }
    }
  }

  if (targetLine === -1) {
    console.warn(
      `[auto-heal] Could not find locator "${originalLocator}" in ${testFile}`
    );
    return null;
  }

  // Build the modified line
  const originalLine = lines[targetLine];
  const modifiedLine = originalLine.replace(originalLocator, healedLocator);

  // Generate unified diff
  const relPath = path.relative(process.cwd(), testFile);
  const contextBefore = lines.slice(Math.max(0, targetLine - 3), targetLine);
  const contextAfter = lines.slice(targetLine + 1, targetLine + 4);

  const startLine = Math.max(0, targetLine - 3) + 1; // 1-based
  const lineCount = contextBefore.length + 1 + contextAfter.length;

  const diffContent = [
    `--- a/${relPath}`,
    `+++ b/${relPath}`,
    `@@ -${startLine},${lineCount} +${startLine},${lineCount} @@`,
    ...contextBefore.map((l) => ` ${l}`),
    `-${originalLine}`,
    `+${modifiedLine}`,
    ...contextAfter.map((l) => ` ${l}`),
    '', // trailing newline
  ].join('\n');

  // Write diff file
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  const timestamp = Date.now().toString(36);
  const safeName = path.basename(testFile, path.extname(testFile));
  const diffFileName = `${safeName}-${targetLine + 1}-${timestamp}.diff`;
  const diffPath = path.join(outputDir, diffFileName);

  fs.writeFileSync(diffPath, diffContent, 'utf-8');

  return {
    diffPath,
    diffContent,
    testFile,
    lineNumber: targetLine + 1, // 1-based
    originalLocator,
    healedLocator,
  };
}
