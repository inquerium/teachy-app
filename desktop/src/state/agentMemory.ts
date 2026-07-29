import { TEACHY_SOUL } from '../data/soul';
import type { ActiveAskPath } from './askPath';
import type { AgentPlan } from './agentPlan';

export interface AgentMemoryLogEntry {
  at: string;
  kind: 'turn' | 'plan' | 'act' | 'heartbeat' | 'milestone';
  text: string;
  toolId?: string | null;
}

export interface DurableAgentState {
  askPath: ActiveAskPath | null;
  plan: AgentPlan | null;
  conversation: Array<{ role: 'user' | 'assistant'; text: string }>;
  memoryLog: AgentMemoryLogEntry[];
  updatedAt: string;
}

export function buildSoulPromptSection(): string {
  return `
TEACHY SOUL (always on — this is who you are):
${TEACHY_SOUL.trim()}
`;
}

export function buildMemoryLogPromptSection(entries: AgentMemoryLogEntry[] | null | undefined): string {
  if (!entries || entries.length === 0) {
    return `
MEMORY LOG: empty — first moments with this learner.`;
  }

  const recent = entries.slice(-12);
  const lines = recent.map((entry) => `- [${entry.kind}] ${entry.text}`);
  return `
MEMORY LOG (durable across sessions — newest last):
${lines.join('\n')}`;
}

export function createMemoryEntry(
  kind: AgentMemoryLogEntry['kind'],
  text: string,
  toolId?: string | null,
): AgentMemoryLogEntry {
  return {
    at: new Date().toISOString(),
    kind,
    text: text.replace(/\s+/g, ' ').trim().slice(0, 280),
    toolId: toolId ?? null,
  };
}

export const EMPTY_DURABLE_STATE: DurableAgentState = {
  askPath: null,
  plan: null,
  conversation: [],
  memoryLog: [],
  updatedAt: new Date(0).toISOString(),
};
