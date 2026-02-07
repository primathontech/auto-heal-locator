/**
 * fragilityAnalyzer.ts
 *
 * Static analysis tool that scans test files for fragile locators
 * and suggests more resilient alternatives.
 *
 * Fragility indicators:
 *  - Dynamic-looking IDs (UUIDs, timestamps, numeric suffixes)
 *  - Deep nesting (div > div > div > span)
 *  - Positional selectors (:nth-child, :nth-of-type, :first-child, :last-child)
 *  - Very long selectors (>100 chars)
 *  - Tag-only selectors (div, span) with no qualifying attributes
 *  - Class-based selectors with auto-generated classes (e.g. css-1abc23, sc-1abc23)
 *  - Index-based locators (.nth(n) where n > 3)
 *  - XPath with positional predicates
 *
 * Usage:
 *   auto-heal analyze tests/
 */

import * as fs from 'fs';
import * as path from 'path';

export interface FragilityIssue {
  file: string;
  line: number;
  locator: string;
  risk: 'high' | 'medium' | 'low';
  reason: string;
  suggestion: string;
}

export interface AnalysisReport {
  filesScanned: number;
  locatorsFound: number;
  issues: FragilityIssue[];
  summary: { high: number; medium: number; low: number };
}

/**
 * Regex patterns to extract locator strings from test files.
 */
const LOCATOR_PATTERNS = [
  // page.locator('...'), page.locator("...")
  /\.locator\(\s*['"`]([^'"`]+)['"`]\s*\)/g,
  // hp.click('...'), hp.fill('...', ...), hp.hover('...'), etc
  /\.(?:click|fill|type|hover|check|uncheck|focus|press|selectOption)\(\s*['"`]([^'"`]+)['"`]/g,
  // page.$('...'), page.$$('...')
  /\.\$\$?\(\s*['"`]([^'"`]+)['"`]\s*\)/g,
  // page.waitForSelector('...')
  /\.waitForSelector\(\s*['"`]([^'"`]+)['"`]/g,
  // getByRole, getByTestId, getByText — these are usually fine, skip
];

/**
 * Patterns indicating dynamic/fragile IDs.
 */
const DYNAMIC_ID_PATTERNS = [
  /[0-9a-f]{8}-[0-9a-f]{4}/i,   // UUID fragment
  /[_-]\d{10,}/,                  // Timestamps
  /[_-][0-9a-f]{6,}$/i,           // Hex suffixes
  /_\d+$/,                        // Numeric suffixes like _123
  /^[a-z]+-[a-z0-9]{5,}$/i,      // Generated like "comp-a3f8c2"
];

/**
 * Patterns indicating auto-generated CSS classes.
 */
const GENERATED_CLASS_PATTERNS = [
  /^css-[a-z0-9]+/i,             // CSS-in-JS (emotion, styled-components)
  /^sc-[a-z0-9]+/i,              // styled-components
  /^_[a-z0-9]{5,}/i,             // CSS modules
  /^jsx-[a-z0-9]+/i,             // Next.js
  /^svelte-[a-z0-9]+/i,          // Svelte
  /^tw-[a-z0-9]+/i,              // Tailwind
];

/**
 * Analyze a set of test files for fragile locators.
 */
export function analyzeFiles(filePaths: string[]): AnalysisReport {
  const issues: FragilityIssue[] = [];
  let locatorsFound = 0;

  for (const filePath of filePaths) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const content = fs.readFileSync(filePath, 'utf-8');
      const lines = content.split('\n');

      // Extract locators with line numbers
      const locators = extractLocators(content, lines, filePath);
      locatorsFound += locators.length;

      // Analyze each locator
      for (const loc of locators) {
        const locIssues = analyzeLocator(loc.selector, loc.file, loc.line);
        issues.push(...locIssues);
      }
    } catch {}
  }

  return {
    filesScanned: filePaths.length,
    locatorsFound,
    issues: issues.sort((a, b) => {
      const riskOrder = { high: 0, medium: 1, low: 2 };
      return riskOrder[a.risk] - riskOrder[b.risk];
    }),
    summary: {
      high: issues.filter(i => i.risk === 'high').length,
      medium: issues.filter(i => i.risk === 'medium').length,
      low: issues.filter(i => i.risk === 'low').length,
    },
  };
}

function extractLocators(
  content: string,
  lines: string[],
  filePath: string
): Array<{ selector: string; file: string; line: number }> {
  const results: Array<{ selector: string; file: string; line: number }> = [];
  const seen = new Set<string>();

  for (const pattern of LOCATOR_PATTERNS) {
    // Reset the regex
    const regex = new RegExp(pattern.source, pattern.flags);
    let match: RegExpExecArray | null;

    while ((match = regex.exec(content)) !== null) {
      const selector = match[1];
      const key = filePath + ':' + selector;
      if (seen.has(key)) continue;
      seen.add(key);

      // Find line number
      const beforeMatch = content.substring(0, match.index);
      const lineNum = beforeMatch.split('\n').length;

      results.push({ selector, file: filePath, line: lineNum });
    }
  }

  return results;
}

function analyzeLocator(selector: string, file: string, line: number): FragilityIssue[] {
  const issues: FragilityIssue[] = [];

  // Check 1: Dynamic-looking IDs
  const idMatch = selector.match(/#([^\s.[\]:>+~,]+)/);
  if (idMatch) {
    for (const pattern of DYNAMIC_ID_PATTERNS) {
      if (pattern.test(idMatch[1])) {
        issues.push({
          file, line, locator: selector, risk: 'high',
          reason: `ID "${idMatch[1]}" appears dynamically generated`,
          suggestion: 'Use data-testid, role, or text-based locator instead',
        });
        break;
      }
    }
  }

  // Check 2: Auto-generated CSS classes
  const classMatches = selector.match(/\.([a-zA-Z_-][a-zA-Z0-9_-]*)/g);
  if (classMatches) {
    for (const cls of classMatches) {
      const className = cls.substring(1);
      for (const pattern of GENERATED_CLASS_PATTERNS) {
        if (pattern.test(className)) {
          issues.push({
            file, line, locator: selector, risk: 'high',
            reason: `Class "${className}" looks auto-generated (CSS-in-JS/modules)`,
            suggestion: 'Use data-testid or aria-label instead of generated classes',
          });
          break;
        }
      }
    }
  }

  // Check 3: Deep nesting (>4 levels of descendants)
  const descendantCount = (selector.match(/\s*>\s*/g) || []).length;
  const spaceCount = selector.split(/\s+/).length - 1;
  if (descendantCount >= 4 || spaceCount >= 5) {
    issues.push({
      file, line, locator: selector, risk: 'medium',
      reason: `Deeply nested selector (${descendantCount} child combinators, ${spaceCount} descendant levels)`,
      suggestion: 'Target the element directly with an ID, data-testid, or unique attribute',
    });
  }

  // Check 4: Positional selectors
  if (/:(nth-child|nth-of-type|first-child|last-child|first-of-type|last-of-type)\(/.test(selector)) {
    issues.push({
      file, line, locator: selector, risk: 'medium',
      reason: 'Positional selector breaks when elements are added/removed/reordered',
      suggestion: 'Add data-testid to the target element or use text/role based locator',
    });
  }

  // Check 5: Very long selectors
  if (selector.length > 100) {
    issues.push({
      file, line, locator: selector, risk: 'medium',
      reason: `Selector is ${selector.length} characters long — brittle and hard to maintain`,
      suggestion: 'Simplify by targeting unique attributes closer to the element',
    });
  }

  // Check 6: Tag-only selectors (too broad)
  if (/^(div|span|p|a|button|li|ul|input|img|section|article|header|footer|main|nav|form|table|tr|td)$/i.test(selector.trim())) {
    issues.push({
      file, line, locator: selector, risk: 'low',
      reason: `Tag-only selector "${selector}" is too broad — matches many elements`,
      suggestion: 'Add qualifying attributes: role, aria-label, data-testid, or text content',
    });
  }

  // Check 7: XPath with positional predicates
  if (selector.startsWith('//') || selector.startsWith('xpath=')) {
    if (/\[\d+\]/.test(selector)) {
      issues.push({
        file, line, locator: selector, risk: 'medium',
        reason: 'XPath with positional predicate breaks when DOM order changes',
        suggestion: 'Use attribute-based XPath or switch to CSS/text locator',
      });
    }
  }

  // Check 8: .nth() with high index
  const nthMatch = selector.match(/\.nth\((\d+)\)/);
  if (nthMatch && parseInt(nthMatch[1], 10) > 3) {
    issues.push({
      file, line, locator: selector, risk: 'medium',
      reason: `.nth(${nthMatch[1]}) is fragile — depends on element order`,
      suggestion: 'Add unique identifiers to elements or use data-testid',
    });
  }

  return issues;
}

/**
 * Find all test files in a directory recursively.
 */
export function findTestFiles(dir: string): string[] {
  const results: string[] = [];

  function walk(d: string): void {
    try {
      const entries = fs.readdirSync(d);
      for (const entry of entries) {
        if (entry === 'node_modules' || entry === '.git' || entry === 'dist') continue;
        const fullPath = path.join(d, entry);
        try {
          const content = fs.readFileSync(fullPath, 'utf-8');
          // Check if it's a file (has content) or directory (throws)
          if (/\.(spec|test)\.[jt]sx?$/.test(entry)) {
            results.push(fullPath);
          }
        } catch {
          // It's a directory — recurse
          walk(fullPath);
        }
      }
    } catch {}
  }

  walk(dir);
  return results;
}

/**
 * Format the analysis report for terminal output.
 */
export function formatReport(report: AnalysisReport): string {
  const lines: string[] = [];

  lines.push('');
  lines.push('═══════════════════════════════════════════════════════════════');
  lines.push('  AUTO-HEAL FRAGILITY ANALYSIS');
  lines.push('═══════════════════════════════════════════════════════════════');
  lines.push('');
  lines.push(`  Files scanned:  ${report.filesScanned}`);
  lines.push(`  Locators found: ${report.locatorsFound}`);
  lines.push(`  Issues found:   ${report.issues.length}`);
  lines.push(`    High risk:    ${report.summary.high}`);
  lines.push(`    Medium risk:  ${report.summary.medium}`);
  lines.push(`    Low risk:     ${report.summary.low}`);
  lines.push('');

  if (report.issues.length === 0) {
    lines.push('  No fragility issues found. Your locators look solid.');
    return lines.join('\n');
  }

  lines.push('───────────────────────────────────────────────────────────────');

  for (const issue of report.issues) {
    const icon = issue.risk === 'high' ? '[HIGH]' : issue.risk === 'medium' ? '[MED] ' : '[LOW] ';
    const fileName = path.basename(issue.file);
    lines.push(`  ${icon} ${fileName}:${issue.line}`);
    lines.push(`         Locator: ${issue.locator.substring(0, 80)}${issue.locator.length > 80 ? '...' : ''}`);
    lines.push(`         Reason:  ${issue.reason}`);
    lines.push(`         Fix:     ${issue.suggestion}`);
    lines.push('');
  }

  lines.push('═══════════════════════════════════════════════════════════════');
  return lines.join('\n');
}
