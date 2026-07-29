// Types for the harness loader, so the renderer-side test suite can import it.
// The module stays CommonJS because it runs in the Electron main process.

export interface CustomAcpRuntime {
  id: string;
  label: string;
  subscriptionName: string;
  adapterCommand: string;
  adapterArgs: string[];
  adapterEnv: Record<string, string>;
  adapterPackage: string;
  vendorCommand: string;
  vendorInstall: string;
  loginCommand: string;
  authProbe: Record<string, unknown> | null;
  restrictiveMode: string | null;
  docsURL: string;
  isCustom: true;
}

/** Validates one parsed harness. Returns exactly one of `runtime` or `error`. */
export function normalizeHarness(
  raw: unknown,
  sourceName?: string,
): { runtime: CustomAcpRuntime; error?: undefined } | { runtime?: undefined; error: string };

export function loadCustomRuntimes(directory?: string): {
  runtimes: CustomAcpRuntime[];
  errors: string[];
};

export function harnessDirectory(): string;
export function ensureHarnessDirectory(): string;
export const TEMPLATE: Record<string, unknown>;
