import { describe, expect, it } from 'vitest';
import { buildPlanPromptSection } from './agentPlan';
import { buildMemoryLogPromptSection, buildSoulPromptSection, createMemoryEntry } from './agentMemory';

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
  it('includes soul that forbids doing it for them', () => {
    const soul = buildSoulPromptSection();
    expect(soul).toContain('TEACHY SOUL');
    expect(soul).toMatch(/never do it for them/i);
    expect(soul).not.toMatch(/use tools to act/i);
  });

  it('includes memory log lines', () => {
    const log = buildMemoryLogPromptSection([
      createMemoryEntry('turn', 'Locked Vapi for voice agent', 'vapi'),
    ]);
    expect(log).toContain('Locked Vapi');
  });
});
