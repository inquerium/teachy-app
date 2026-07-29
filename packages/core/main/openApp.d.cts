// Types for the curated app launcher, so the shared suite can test the refusals.

export interface LaunchInstruction {
  command: string;
  args: string[];
}
export interface LaunchRefusal {
  error: string;
}

export function resolveLaunch(
  appId: unknown,
  platform?: NodeJS.Platform | string,
): LaunchInstruction | LaunchRefusal;
export function availableAppIds(platform?: NodeJS.Platform | string): string[];
export function openApp(appId: string, platform?: NodeJS.Platform | string): Promise<boolean>;
export const KNOWN_APPS: Record<string, { label: string; darwin: unknown; win32: unknown }>;
