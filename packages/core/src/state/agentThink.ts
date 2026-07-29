import type { ActiveAskPath } from './askPath';

/**
 * OpenClaw-style private reasoning: the model thinks, then speaks.
 * Scratchpad never reaches TTS / overlay speech.
 */

export const THINK_SCRATCHPAD_INSTRUCTIONS = `
PRIVATE REASONING (OpenClaw-style — think, then act):
Before any spoken words, write a short private scratchpad inside [THINK]...[/THINK].
The learner never hears this. Structure it as plain lines:
goal: <one line — what they are trying to finish>
observe: <what you see on screen that matters right now>
next: <the single next move>
risk: <how this could go wrong / what to watch>
then: <optional one-line follow-on after they do the next move>
After [/THINK], speak only 1–2 short sentences that execute that next move.
Never read the scratchpad aloud. Never skip [THINK] on a real coaching turn.
`;

const THINK_BLOCK_PATTERN = /\[THINK\]([\s\S]*?)\[\/THINK\]/i;
const ANY_THINK_PATTERN = /\[THINK\][\s\S]*?\[\/THINK\]/gi;

export interface ParsedThinkScratchpad {
  raw: string;
  goal: string | null;
  observe: string | null;
  next: string | null;
  risk: string | null;
  then: string | null;
  openLoops: string[];
}

export function extractThinkScratchpad(modelReplyText: string): {
  scratchpad: ParsedThinkScratchpad | null;
  remainder: string;
} {
  const match = modelReplyText.match(THINK_BLOCK_PATTERN);
  if (!match) {
    return { scratchpad: null, remainder: modelReplyText };
  }

  const raw = match[1].trim();
  const remainder = modelReplyText.replace(ANY_THINK_PATTERN, '').trim();
  return {
    scratchpad: parseThinkBody(raw),
    remainder,
  };
}

function parseThinkBody(raw: string): ParsedThinkScratchpad {
  const lines = raw.split(/\n/).map((line) => line.trim()).filter(Boolean);
  const field = (name: string): string | null => {
    const prefix = `${name}:`;
    const hit = lines.find((line) => line.toLowerCase().startsWith(prefix));
    if (!hit) {
      return null;
    }
    return hit.slice(prefix.length).trim() || null;
  };

  const next = field('next');
  const then = field('then');
  const openLoops = [next, then].filter((value): value is string => Boolean(value));

  return {
    raw,
    goal: field('goal'),
    observe: field('observe'),
    next,
    risk: field('risk'),
    then,
    openLoops,
  };
}

/** Fold private reasoning into the Ask path so the next turn inherits it. */
export function applyThinkToAskPath(
  path: ActiveAskPath,
  scratchpad: ParsedThinkScratchpad | null,
): ActiveAskPath {
  if (!scratchpad) {
    return path;
  }

  return {
    ...path,
    goalInOneLine: scratchpad.goal || path.goalInOneLine,
    openLoops: scratchpad.openLoops.length > 0 ? scratchpad.openLoops.slice(0, 4) : path.openLoops,
  };
}
