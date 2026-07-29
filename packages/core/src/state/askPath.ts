import {
  detectStackOverride,
  matchStackTool,
  STACK_REGISTRY,
  type StackTool,
} from './stackRegistry';

const MAX_COACH_MOVES = 5;
const STICKY_KEEP_WITHOUT_MATCH = 3;

export interface ActiveAskPath {
  intent: string;
  toolId: string | null;
  goalInOneLine: string;
  stepIndex: number;
  stickyTurns: number;
  lastCoachMoves: string[];
  openLoops: string[];
  overrideNote: string | null;
}

export function createAskPathFromTurn(
  userQuestion: string,
  matchedTool: StackTool | null,
): ActiveAskPath {
  return {
    intent: matchedTool?.id ?? summarizeIntent(userQuestion),
    toolId: matchedTool?.id ?? null,
    goalInOneLine: truncateGoal(userQuestion),
    stepIndex: 0,
    stickyTurns: 1,
    lastCoachMoves: [],
    openLoops: [],
    overrideNote: null,
  };
}

/**
 * Advances or resets the on-the-go Ask path.
 * Same tool / continuation → grip tighter. Clear new tool match → new path.
 */
export function advanceAskPath(
  previous: ActiveAskPath | null,
  userQuestion: string,
  matchedTool: StackTool | null,
): ActiveAskPath {
  if (!previous) {
    return createAskPathFromTurn(userQuestion, matchedTool);
  }

  if (matchedTool && previous.toolId && matchedTool.id !== previous.toolId) {
    return createAskPathFromTurn(userQuestion, matchedTool);
  }

  if (looksLikeTopicReset(userQuestion) && !matchedTool) {
    return createAskPathFromTurn(userQuestion, null);
  }

  const registryLocked =
    matchedTool ?? (previous.toolId ? matchStackToolById(previous.toolId) : null);

  const overrideNote = registryLocked
    ? detectStackOverride(userQuestion, registryLocked) ?? previous.overrideNote
    : previous.overrideNote;

  const keepWithoutMatch =
    !matchedTool && previous.stickyTurns >= STICKY_KEEP_WITHOUT_MATCH && Boolean(previous.toolId);

  if (!matchedTool && !keepWithoutMatch && !previous.toolId) {
    return {
      ...previous,
      stickyTurns: previous.stickyTurns + 1,
      stepIndex: previous.stepIndex + 1,
      overrideNote,
    };
  }

  return {
    intent: matchedTool?.id ?? previous.intent,
    toolId: matchedTool?.id ?? previous.toolId,
    goalInOneLine: previous.goalInOneLine || truncateGoal(userQuestion),
    stepIndex: previous.stepIndex + 1,
    stickyTurns: previous.stickyTurns + 1,
    lastCoachMoves: previous.lastCoachMoves,
    openLoops: previous.openLoops,
    overrideNote,
  };
}

export function recordCoachMove(path: ActiveAskPath, spokenReply: string): ActiveAskPath {
  const move = truncateGoal(spokenReply);
  const lastCoachMoves = [...path.lastCoachMoves, move];
  while (lastCoachMoves.length > MAX_COACH_MOVES) {
    lastCoachMoves.shift();
  }
  return { ...path, lastCoachMoves };
}

export function resolvePathTool(path: ActiveAskPath | null): StackTool | null {
  if (!path?.toolId) {
    return null;
  }
  return matchStackToolById(path.toolId) ?? matchStackTool(path.toolId);
}

export function buildAskPathPromptSection(path: ActiveAskPath | null): string {
  if (!path) {
    return '';
  }

  const moves =
    path.lastCoachMoves.length > 0
      ? path.lastCoachMoves.map((move, index) => `${index + 1}. ${move}`).join('\n')
      : '(none yet)';

  const loops =
    path.openLoops.length > 0
      ? path.openLoops.map((loop, index) => `${index + 1}. ${loop}`).join('\n')
      : '(none)';

  return `
ACTIVE ASK PATH (on-the-go — not a course):
Goal: ${path.goalInOneLine}
Step index: ${path.stepIndex} (turns on this path: ${path.stickyTurns})
Locked tool id: ${path.toolId ?? 'none'}
Open loops (from your last private think):
${loops}
Recent coach moves:
${moves}

Be agentic: assume they are mid-path. Give THE next concrete move on what you see.
Do not restart from zero. Do not ask "what are you building?" if the goal above is clear.
Do not dump a full multi-step plan — one grip, one move, then wait for them.`;
}

function matchStackToolById(toolId: string): StackTool | null {
  return STACK_REGISTRY.find((tool) => tool.id === toolId) ?? null;
}

function truncateGoal(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= 160) {
    return collapsed;
  }
  return `${collapsed.slice(0, 157)}…`;
}

function summarizeIntent(text: string): string {
  return truncateGoal(text).slice(0, 48).toLowerCase();
}

function looksLikeTopicReset(text: string): boolean {
  return /\b(never ?mind|new (topic|question|thing)|something (else|different)|different (question|topic)|start over|unrelated)\b/i.test(
    text,
  );
}
