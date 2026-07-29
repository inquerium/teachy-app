import { postOpenRouterChat } from './openRouterClient';
import type { StackTool } from './stackRegistry';
import type { ActiveAskPath } from './askPath';

export interface AgentPlanStep {
  id: string;
  goal: string;
  doneWhen: string;
}

export interface AgentPlan {
  title: string;
  steps: AgentPlanStep[];
  currentStepIndex: number;
}

/**
 * Ask the model for a short on-the-go plan (not a course). Used when a stack
 * lock starts and we want multi-step grip beyond single next-move coaching.
 */
export async function generateAgentPlan({
  apiKey,
  modelIdentifier,
  userGoal,
  lockedTool,
}: {
  apiKey: string;
  modelIdentifier: string;
  userGoal: string;
  lockedTool: StackTool | null;
}): Promise<AgentPlan | null> {
  const toolLine = lockedTool
    ? `Default tool: ${lockedTool.displayName} (${lockedTool.url}). Why: ${lockedTool.whyWePickThis}`
    : 'No locked tool.';

  const response = await postOpenRouterChat(apiKey, {
    model: modelIdentifier,
    temperature: 0.2,
    messages: [
      {
        role: 'system',
        content: `You are Teachy's planner. Reply with ONLY valid JSON:
{"title":"...","steps":[{"id":"s1","goal":"...","doneWhen":"..."}]}
3 to 6 steps max. Each step is one screen-level move a learner can do.
doneWhen is what the screen should show when the step is finished.
No markdown fences.`,
      },
      {
        role: 'user',
        content: `Learner goal: ${userGoal}\n${toolLine}`,
      },
    ],
  });

  if (!response.ok) {
    return null;
  }

  const json = await response.json();
  const content = json?.choices?.[0]?.message?.content;
  if (typeof content !== 'string') {
    return null;
  }

  try {
    const cleaned = content.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
    const parsed = JSON.parse(cleaned) as { title?: string; steps?: AgentPlanStep[] };
    if (!parsed.steps || !Array.isArray(parsed.steps) || parsed.steps.length === 0) {
      return null;
    }
    return {
      title: parsed.title || userGoal.slice(0, 80),
      steps: parsed.steps.slice(0, 6).map((step, index) => ({
        id: step.id || `s${index + 1}`,
        goal: String(step.goal || ''),
        doneWhen: String(step.doneWhen || step.goal || ''),
      })),
      currentStepIndex: 0,
    };
  } catch {
    return null;
  }
}

export function buildPlanPromptSection(plan: AgentPlan | null | undefined): string {
  if (!plan || plan.steps.length === 0) {
    return '';
  }

  const lines = plan.steps.map((step, index) => {
    const marker = index === plan.currentStepIndex ? '→' : index < plan.currentStepIndex ? '✓' : '·';
    return `${marker} ${step.id}: ${step.goal} (done when: ${step.doneWhen})`;
  });

  return `
ACTIVE AGENT PLAN — "${plan.title}":
${lines.join('\n')}
Coach ONLY the → step. When the screen matches its doneWhen, say the step is done and move to the next.`;
}

export function advancePlanIfNeeded(
  path: ActiveAskPath,
  plan: AgentPlan | null,
  thinkNext: string | null,
): { path: ActiveAskPath; plan: AgentPlan | null } {
  if (!plan) {
    return { path, plan };
  }
  // Soft advance: if think named "done" / "next step" bump index
  if (thinkNext && /\b(done|completed|next step|move on)\b/i.test(thinkNext)) {
    const nextIndex = Math.min(plan.currentStepIndex + 1, plan.steps.length - 1);
    return {
      path: { ...path, stepIndex: nextIndex },
      plan: { ...plan, currentStepIndex: nextIndex },
    };
  }
  return { path, plan };
}

export function wantsAutonomousAct(userQuestion: string): boolean {
  return /\b(do it for me|just do it|go ahead( and)?( do| click| type)?|take over|you (do|click|type)|handle it|autonomous)\b/i.test(
    userQuestion,
  );
}
