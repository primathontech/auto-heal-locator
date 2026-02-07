/**
 * Minimal Playwright type stubs for auto-heal-locators compilation.
 * In production, the real @playwright/test types are used via peerDependencies.
 */

declare module 'playwright' {
  export interface ElementHandle {
    getAttribute(name: string): Promise<string | null>;
    textContent(): Promise<string | null>;
    innerHTML(): Promise<string>;
    evaluate<R>(pageFunction: (el: Element, ...args: any[]) => R, ...args: any[]): Promise<R>;
  }

  export interface Locator {
    click(options?: { timeout?: number }): Promise<void>;
    fill(value: string, options?: { timeout?: number }): Promise<void>;
    type(text: string, options?: { timeout?: number }): Promise<void>;
    check(options?: { timeout?: number }): Promise<void>;
    uncheck(options?: { timeout?: number }): Promise<void>;
    selectOption(values: string | string[], options?: { timeout?: number }): Promise<string[]>;
    hover(options?: { timeout?: number }): Promise<void>;
    focus(options?: { timeout?: number }): Promise<void>;
    press(key: string, options?: { timeout?: number }): Promise<void>;
    waitFor(options?: { state?: 'attached' | 'detached' | 'visible' | 'hidden'; timeout?: number }): Promise<void>;
    count(): Promise<number>;
    elementHandle(): Promise<ElementHandle | null>;
    elementHandles(): Promise<ElementHandle[]>;
    first(): Locator;
    last(): Locator;
    nth(index: number): Locator;
    textContent(): Promise<string | null>;
    getAttribute(name: string): Promise<string | null>;
    innerHTML(): Promise<string>;
    innerText(): Promise<string>;
    isVisible(): Promise<boolean>;
    isEnabled(): Promise<boolean>;
    evaluate<R>(pageFunction: (el: Element, ...args: any[]) => R, ...args: any[]): Promise<R>;
  }

  export interface FrameLocator {
    locator(selector: string): Locator;
    first(): FrameLocator;
    last(): FrameLocator;
    nth(index: number): FrameLocator;
  }

  export interface Page {
    locator(selector: string): Locator;
    frameLocator(selector: string): FrameLocator;
    $(selector: string): Promise<ElementHandle | null>;
    $$(selector: string): Promise<ElementHandle[]>;
    content(): Promise<string>;
    url(): string;
    title(): Promise<string>;
    evaluate<R>(pageFunction: ((...args: any[]) => R) | string, ...args: any[]): Promise<R>;
    waitForSelector(selector: string, options?: { state?: string; timeout?: number }): Promise<ElementHandle | null>;
    goto(url: string, options?: { timeout?: number; waitUntil?: string }): Promise<any>;
  }

  export interface Browser {
    newPage(): Promise<Page>;
    close(): Promise<void>;
  }

  export interface BrowserContext {
    newPage(): Promise<Page>;
    close(): Promise<void>;
  }

  export const chromium: {
    launch(options?: { headless?: boolean }): Promise<Browser>;
  };

  export const firefox: {
    launch(options?: { headless?: boolean }): Promise<Browser>;
  };

  export const webkit: {
    launch(options?: { headless?: boolean }): Promise<Browser>;
  };
}

declare module '@playwright/test' {
  export * from 'playwright';
}
