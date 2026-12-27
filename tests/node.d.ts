// Minimal Node.js stdlib declarations for test files so the repo stays
// free of package.json and node_modules. Included only by tsconfig.test.json.

declare const process: {
  readonly env: Readonly<Record<string, string | undefined>>;
};

declare module "node:assert/strict" {
  export function equal(actual: unknown, expected: unknown, message?: string): void;
  export function notEqual(actual: unknown, expected: unknown, message?: string): void;
  export function deepEqual(actual: unknown, expected: unknown, message?: string): void;
  export function ok(value: unknown, message?: string): asserts value;
  export function match(value: string, regExp: RegExp, message?: string): void;
  export function fail(message?: string): never;
  export function rejects(block: () => Promise<unknown>, error?: RegExp | Error): Promise<void>;
  export function doesNotThrow(block: () => unknown, message?: string): void;
  const strictAssert: {
    readonly equal: typeof equal;
    readonly notEqual: typeof notEqual;
    readonly deepEqual: typeof deepEqual;
    readonly ok: typeof ok;
    readonly match: typeof match;
    readonly fail: typeof fail;
    readonly rejects: typeof rejects;
    readonly doesNotThrow: typeof doesNotThrow;
  };
  export default strictAssert;
}

declare module "node:fs" {
  export function existsSync(path: string | URL): boolean;
  export function readFileSync(path: string | URL, encoding: "utf8"): string;
  export function readdirSync(path: string | URL, options?: { readonly recursive?: boolean }): string[];
  export function statSync(path: string | URL): { isDirectory(): boolean };
}

declare module "node:path" {
  export const sep: string;
  export function dirname(p: string): string;
  export function join(...paths: readonly string[]): string;
  export function normalize(p: string): string;
  export function relative(from: string, to: string): string;
  export function resolve(...paths: readonly string[]): string;
  const pathModule: {
    readonly sep: typeof sep;
    readonly dirname: typeof dirname;
    readonly join: typeof join;
    readonly normalize: typeof normalize;
    readonly relative: typeof relative;
    readonly resolve: typeof resolve;
  };
  export default pathModule;
}

declare module "node:test" {
  export function describe(name: string, fn: () => void | Promise<void>): void;
  export function it(name: string, fn: () => void | Promise<void>): void;
}

declare module "node:url" {
  export function fileURLToPath(url: string | URL): string;
}

declare module "node:vm" {
  export function runInNewContext(
    code: string,
    contextObject: Record<string, unknown>,
    options?: { readonly filename?: string },
  ): unknown;
  const vmModule: {
    readonly runInNewContext: typeof runInNewContext;
  };
  export default vmModule;
}
