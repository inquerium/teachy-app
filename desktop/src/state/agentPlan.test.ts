import { describe, expect, it } from 'vitest';
import { buildPlanPromptSection, wantsAutonomousAct } from './agentPlan';
import { buildMemoryLogPromptSection, createMemoryEntry } from './agentMemory';
import { buildSoulPromptSection } from './agentMemory';

describe('wantsAutonomousAct', () => {
  it('detects do-it-for-me phrasing', () => {
    expect(wantsAutonomousAct('just do it for me')).toBe(true);
    expect(wantsAutonomousAct('go ahead and click sign up')).toBe(true);
    expect(wantsAutonomousAct('what should I click')).toBe(false);
  });
});

describe('buildPlanPromptSection', () => {
  it('marks the current step with an arrow', () => {
    const section = buildPlanPromptSection({
      title: 'Voice agent on Vapi',
      currentStepIndex: 1,
      steps: [
        { id: 's1', goal: 'Open vapi.ai', doneWhen: 'signup visible' },
        { id: 's2', goal: 'Sign in', doneWhen: 'dashboard' },
      ],
    });
    expect(section).toContain('→ s2');
    expect(section).toContain('✓ s1');
  });
});

describe('agent memory prompt', () => {
  it('includes soul and memory log', () => {
    expect(buildSoulPromptSection()).toContain('TEACHY SOUL');
    const log = buildMemoryLogPromptSection([
      createMemoryEntry('turn', 'Locked Vapi for voice agent', 'vapi'),
    ]);
    expect(log).toContain('Locked Vapi');
  });
});
