/**
 * nodeModel.ts
 *
 * DOM Node model matching Healenium's Node structure.
 * Captures tag, id, classes, innerText, attributes, and sibling index
 * for each element in a path from target to document root.
 */

/**
 * A single DOM node in the element path.
 * Mirrors Healenium's Node.java structure.
 */
export interface DomNode {
  /** HTML tag name (lowercase) */
  tag: string;
  /** Element ID attribute (empty string if none) */
  id: string;
  /** Sibling index among same-tag siblings (0-based) */
  index: number;
  /** Set of CSS class names */
  classes: string[];
  /** Direct inner text content (trimmed, max 200 chars) */
  innerText: string;
  /** All other HTML attributes as key-value pairs */
  attributes: Record<string, string>;
}

/**
 * A full path from an element to the document root.
 * Index 0 = the target element, last = closest to <html>.
 */
export type NodePath = DomNode[];

/**
 * Snapshot of an element stored for future comparison.
 * Matches Healenium's Selector storage.
 */
export interface ElementSnapshot {
  /** Unique ID for this snapshot */
  uid: string;
  /** Page URL where element was found */
  url: string;
  /** The original locator string */
  locator: string;
  /** Locator type: css, xpath, text */
  locatorType: string;
  /** The action being performed (click, fill, etc.) */
  command: string;
  /** DOM path from element to root */
  nodePath: NodePath;
  /** Test file path */
  testFile: string;
  /** Test method / describe block */
  testMethod: string;
  /** When this snapshot was captured */
  createdAt: string;
  /** Whether healing is enabled for this selector */
  enableHealing: boolean;
}

/**
 * JavaScript to execute in-browser via page.evaluate()
 * that captures the full node path from an element to the root.
 *
 * Matches Healenium's itemsWithAttributes.js behavior.
 */
export const CAPTURE_NODE_PATH_JS = `
(element) => {
  const path = [];
  let current = element;

  while (current && current !== document.documentElement) {
    // Count sibling index (among same-tag siblings)
    let index = 0;
    let sibling = current.previousElementSibling;
    while (sibling) {
      if (sibling.tagName === current.tagName) index++;
      sibling = sibling.previousElementSibling;
    }

    // Collect attributes
    const attributes = {};
    for (const attr of current.attributes) {
      if (!['id', 'class'].includes(attr.name)) {
        attributes[attr.name] = attr.value;
      }
    }

    // Get direct text (not children's text)
    let innerText = '';
    for (const child of current.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        innerText += child.textContent;
      }
    }

    path.push({
      tag: current.tagName.toLowerCase(),
      id: current.id || '',
      index: index,
      classes: Array.from(current.classList),
      innerText: innerText.trim().substring(0, 200),
      attributes: attributes
    });

    current = current.parentElement;
  }

  return path;
}
`;

/**
 * Generate a unique snapshot ID.
 */
export function generateSnapshotUid(): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).substring(2, 8);
  return `snap-${ts}-${rand}`;
}
