/**
 * Minimal Node.js type stubs for auto-heal-locators compilation.
 * In production, @types/node provides full typings.
 */

declare module 'fs' {
  export function existsSync(path: string): boolean;
  export function readFileSync(path: string, encoding: string): string;
  export function writeFileSync(path: string, data: string, encoding?: string): void;
  export function appendFileSync(path: string, data: string, encoding?: string): void;
  export function mkdirSync(path: string, options?: { recursive?: boolean }): string | undefined;
  export function copyFileSync(src: string, dest: string): void;
  export function readdirSync(path: string): string[];
}

declare module 'path' {
  export function join(...paths: string[]): string;
  export function resolve(...paths: string[]): string;
  export function dirname(p: string): string;
  export function basename(p: string, ext?: string): string;
  export function extname(p: string): string;
  export function relative(from: string, to: string): string;
}

declare module 'child_process' {
  export interface ExecSyncOptions {
    stdio?: 'inherit' | 'pipe' | 'ignore' | Array<any>;
    env?: Record<string, string>;
    cwd?: string;
  }
  export function execSync(command: string, options?: ExecSyncOptions): Buffer;
}

declare module 'readline' {
  export interface ReadLineInterface {
    question(query: string, callback: (answer: string) => void): void;
    close(): void;
  }
  export function createInterface(options: {
    input: any;
    output: any;
  }): ReadLineInterface;
}

declare module 'net' {
  export interface Socket {
    write(data: Buffer | string): boolean;
    destroy(): void;
    end(): void;
    on(event: 'data', listener: (data: Buffer) => void): this;
    on(event: 'close', listener: () => void): this;
    on(event: 'error', listener: (err: Error) => void): this;
    on(event: string, listener: (...args: any[]) => void): this;
  }
}

declare module 'http' {
  import type { Socket } from 'net';

  export interface IncomingMessage {
    url?: string;
    method?: string;
    headers: Record<string, string | string[] | undefined>;
    on(event: 'data', listener: (chunk: Buffer | string) => void): this;
    on(event: 'end', listener: () => void): this;
    on(event: string, listener: (...args: any[]) => void): this;
  }

  export interface ServerResponse {
    writeHead(statusCode: number, headers?: Record<string, string>): this;
    setHeader(name: string, value: string | number): this;
    end(data?: string | Buffer): void;
    write(data: string | Buffer): boolean;
  }

  export interface Server {
    listen(port: number, hostname?: string, callback?: () => void): Server;
    close(callback?: (err?: Error) => void): Server;
    address(): { address: string; family: string; port: number } | string | null;
    on(event: 'upgrade', listener: (req: IncomingMessage, socket: Socket, head: Buffer) => void): this;
    on(event: string, listener: (...args: any[]) => void): this;
  }

  export function createServer(
    requestListener?: (req: IncomingMessage, res: ServerResponse) => void
  ): Server;
}

declare module 'os' {
  export function homedir(): string;
  export function tmpdir(): string;
  export function platform(): string;
  export function hostname(): string;
}

declare module 'url' {
  export class URL {
    constructor(input: string, base?: string | URL);
    searchParams: URLSearchParams;
    pathname: string;
    hostname: string;
    href: string;
  }
}

declare module 'crypto' {
  export function createHash(algorithm: string): {
    update(data: string): { digest(encoding: string): string };
  };
  export function randomBytes(size: number): Buffer;
}

declare function require(id: string): any;

declare var process: {
  cwd(): string;
  env: Record<string, string | undefined>;
  argv: string[];
  exit(code?: number): never;
  stdin: any;
  stdout: any;
};

declare function setTimeout(callback: (...args: any[]) => void, ms: number, ...args: any[]): any;
declare function clearTimeout(id: any): void;
declare function setInterval(callback: (...args: any[]) => void, ms: number, ...args: any[]): any;
declare function clearInterval(id: any): void;

declare class URL {
  constructor(input: string, base?: string | URL);
  searchParams: URLSearchParams;
  pathname: string;
  hostname: string;
  href: string;
}

interface URLSearchParams {
  get(name: string): string | null;
  has(name: string): boolean;
}

interface Buffer {
  length: number;
  slice(start?: number, end?: number): Buffer;
  toString(encoding?: string): string;
  readUInt16BE(offset: number): number;
  readUInt32BE(offset: number): number;
  writeUInt16BE(value: number, offset: number): number;
  writeUInt32BE(value: number, offset: number): number;
  [index: number]: number;
}

interface BufferConstructor {
  alloc(size: number): Buffer;
  from(data: string | number[] | Buffer, encoding?: string): Buffer;
  concat(list: Buffer[]): Buffer;
}
declare var Buffer: BufferConstructor;
