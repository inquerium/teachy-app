import stackRegistryJson from '../data/stackRegistry.json';

export interface StackTool {
  id: string;
  displayName: string;
  url: string;
  triggerKeywords: string[];
  whyWePickThis: string;
  knowledgeBrief: string;
}

/**
 * Starts as the compiled-in copy of stackRegistry.json — which since decision
 * 0021 is a GENERATED artifact (publish-tool.sh regenerates it from
 * teachy-releases/tools/*.md). That compiled-in copy doubles as the offline
 * fallback: when the synced catalog is unavailable, nothing replaces it.
 */
export const STACK_REGISTRY: StackTool[] = stackRegistryJson as StackTool[];

/**
 * Swaps in the centrally-synced catalog (via the `get-tool-catalog` host
 * command) at startup. Mutates the exported array IN PLACE so every existing
 * import binding — matchStackTool, askPath, tests — keeps working unchanged.
 * Entries that don't hold the StackTool shape are dropped rather than allowed
 * to break prompt building; an empty or invalid payload changes nothing.
 */
export function initializeStackRegistry(tools: StackTool[] | null | undefined): void {
  if (!Array.isArray(tools)) {
    return;
  }
  const usable = tools.filter(
    (tool) =>
      tool &&
      typeof tool.id === 'string' &&
      typeof tool.displayName === 'string' &&
      typeof tool.url === 'string' &&
      Array.isArray(tool.triggerKeywords) &&
      typeof tool.whyWePickThis === 'string' &&
      typeof tool.knowledgeBrief === 'string',
  );
  if (usable.length === 0) {
    return;
  }
  STACK_REGISTRY.splice(0, STACK_REGISTRY.length, ...usable);
}

/**
 * Deterministic match — same idea as Swift TeachyRecommendedToolRegistry.match.
 * Display name wins, then any trigger keyword as a case-insensitive substring.
 */
export function matchStackTool(text: string): StackTool | null {
  const lowered = text.toLowerCase();
  for (const tool of STACK_REGISTRY) {
    if (lowered.includes(tool.displayName.toLowerCase())) {
      return tool;
    }
  }
  for (const tool of STACK_REGISTRY) {
    if (tool.triggerKeywords.some((keyword) => lowered.includes(keyword.toLowerCase()))) {
      return tool;
    }
  }
  return null;
}

/** Learner explicitly rejects the default or names a different vendor. */
export function detectStackOverride(text: string, lockedTool: StackTool | null): string | null {
  const lowered = text.toLowerCase();
  if (!lockedTool) {
    return null;
  }

  const rejectPatterns = [
    new RegExp(`\\bnot\\s+${escapeRegExp(lockedTool.displayName)}\\b`, 'i'),
    new RegExp(`\\bdon't\\s+use\\s+${escapeRegExp(lockedTool.displayName)}\\b`, 'i'),
    new RegExp(`\\bdo not\\s+use\\s+${escapeRegExp(lockedTool.displayName)}\\b`, 'i'),
    new RegExp(`\\binstead\\s+of\\s+${escapeRegExp(lockedTool.displayName)}\\b`, 'i'),
    /\bsomething else\b/i,
    /\bdifferent tool\b/i,
    /\bother (?:option|tool|platform)\b/i,
  ];
  if (rejectPatterns.some((pattern) => pattern.test(lowered))) {
    return 'learner rejected default';
  }

  for (const otherTool of STACK_REGISTRY) {
    if (otherTool.id === lockedTool.id) {
      continue;
    }
    if (lowered.includes(otherTool.displayName.toLowerCase())) {
      return otherTool.displayName;
    }
  }

  return null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Compact registry lines for the system prompt (always present). */
export function buildStackRegistryPromptSection(): string {
  if (STACK_REGISTRY.length === 0) {
    return '';
  }

  const lines = STACK_REGISTRY.map(
    (tool) =>
      `- ${tool.displayName} (${tool.url}): ${tool.whyWePickThis} Triggers: ${tool.triggerKeywords.slice(0, 6).join(', ')}.`,
  );

  return `
STACK DEFAULTS (Vedant's taste — Teachy is not a neutral recommender):
When the learner's ask matches a category below, lock that tool and coach toward it.
Name it early. Do not list five alternatives. Only switch if they explicitly override.
${lines.join('\n')}`;
}

/**
 * `installedState` comes from the machine probe: 'installed' | 'absent', or
 * null when no inventory exists yet — in which case the prompt says nothing,
 * because claiming a tool is missing without having probed would be a lie.
 */
export function buildLockedToolPromptSection(
  tool: StackTool,
  overrideNote: string | null,
  installedState: 'installed' | 'absent' | null = null,
): string {
  if (overrideNote) {
    return `
ACTIVE STACK OVERRIDE: They pushed back on ${tool.displayName}. Honor their override (${overrideNote}). Stay helpful; do not nag them back onto ${tool.displayName}.`;
  }

  const installedAwarenessLine =
    installedState === 'installed'
      ? `\nThey ALREADY HAVE ${tool.displayName} installed on this machine — skip signup/install talk, go straight to using it.`
      : installedState === 'absent'
        ? `\n${tool.displayName} is NOT installed on this machine yet — the first move is getting it set up.`
        : '';

  return `
ACTIVE STACK LOCK — ${tool.displayName} (${tool.url}):
Why: ${tool.whyWePickThis}
Grounding: ${tool.knowledgeBrief}${installedAwarenessLine}
Stay on this tool for the path. One next move on their real screen. Do not dump a long plan.`;
}
