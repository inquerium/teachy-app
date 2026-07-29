// Types for the parts of the ACP locator the renderer-side test suite imports.
// The module itself stays CommonJS because it runs in the Electron main process.

export interface SpawnArgs {
  command: string;
  args: string[];
  options: { windowsVerbatimArguments?: boolean };
}

/**
 * Builds arguments `child_process.spawn` can run for a resolved executable.
 * `platform` and `comSpec` are injectable so the Windows branch is testable
 * from any machine.
 */
export function buildSpawnArgs(
  executablePath: string,
  args?: string[],
  platform?: NodeJS.Platform | string,
  comSpec?: string,
): SpawnArgs;

export function spawnArgsFor(executablePath: string, args?: string[]): SpawnArgs;
export function locate(command: string): string | null;
export function searchPath(): string;
export function adapterEnvironment(): NodeJS.ProcessEnv;
export function invalidateCaches(): void;
export function isExecutable(candidate: string): boolean;
export const IS_WINDOWS: boolean;
