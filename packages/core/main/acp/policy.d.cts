// Types for the ACP edition policy, so the shared test suite can import it.

export interface RuntimeLike {
  id: string;
  isCustom?: boolean;
}

export interface PolicyFeatures {
  allowPersonalAcpRuntimes: boolean;
  allowCustomAcpHarnesses: boolean;
}

export function permittedRuntimes<T extends RuntimeLike>(runtimes: T[], features: PolicyFeatures): T[];
export function isRuntimePermitted(
  runtimeId: string,
  runtimes: RuntimeLike[],
  features: PolicyFeatures,
): boolean;
