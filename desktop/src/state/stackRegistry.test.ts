import { describe, expect, it } from 'vitest';
import { advanceAskPath, recordCoachMove, resolvePathTool } from './askPath';
import {
  buildStackRegistryPromptSection,
  detectStackOverride,
  matchStackTool,
} from './stackRegistry';
import { buildLearnerMemoryPromptSection } from './learnerMemory';
import { buildCompanionSystemPrompt } from './companion';

describe('matchStackTool', () => {
  it('routes voice / customer phone asks to Vapi', () => {
    expect(matchStackTool('I want a voice agent for customer calls')?.id).toBe('vapi');
    expect(matchStackTool('build an AI receptionist')?.id).toBe('vapi');
    expect(matchStackTool('something to answer customers on the phone')?.id).toBe('vapi');
  });

  it('routes website deploy asks to Vercel', () => {
    expect(matchStackTool('help me deploy my website')?.id).toBe('vercel');
    expect(matchStackTool('put it online with a live url for my site')?.id).toBe('vercel');
  });

  it('matches display name even without keyword phrases', () => {
    expect(matchStackTool('open Vapi for me')?.id).toBe('vapi');
  });

  it('returns null when nothing matches', () => {
    expect(matchStackTool('what time is it')).toBeNull();
  });
});

describe('detectStackOverride', () => {
  it('notices an explicit reject of the locked tool', () => {
    const vapi = matchStackTool('voice agent')!;
    expect(detectStackOverride('not Vapi, use something else', vapi)).toBeTruthy();
  });
});

describe('advanceAskPath', () => {
  it('locks Vapi and keeps grip on later turns without re-matching', () => {
    let path = advanceAskPath(null, 'I want a voice agent', matchStackTool('I want a voice agent'));
    expect(path.toolId).toBe('vapi');
    path = advanceAskPath(path, 'ok what next', null);
    path = advanceAskPath(path, 'done that', null);
    path = advanceAskPath(path, 'now what', null);
    expect(path.toolId).toBe('vapi');
    expect(path.stickyTurns).toBeGreaterThanOrEqual(3);
    expect(resolvePathTool(path)?.displayName).toBe('Vapi');
  });

  it('switches path when a new stack category shows up', () => {
    let path = advanceAskPath(null, 'voice agent please', matchStackTool('voice agent please'));
    path = advanceAskPath(
      path,
      'actually help me deploy my website',
      matchStackTool('actually help me deploy my website'),
    );
    expect(path.toolId).toBe('vercel');
    expect(path.stickyTurns).toBe(1);
  });

  it('records recent coach moves for the prompt', () => {
    let path = advanceAskPath(null, 'deploy website', matchStackTool('deploy website'));
    path = recordCoachMove(path, 'Open vercel.com and sign in with GitHub.');
    expect(path.lastCoachMoves[0]).toContain('vercel.com');
  });
});

describe('buildLearnerMemoryPromptSection', () => {
  it('lists skills so the model does not invent a blank slate', () => {
    const section = buildLearnerMemoryPromptSection({
      skillNodes: [
        {
          skillName: 'Make a Website',
          proficiencyLevel: 'practicing',
          completedGoals: 2,
          totalGoals: 5,
        },
      ],
      portfolio: [{ title: 'Nail salon site', courseId: 'make-a-website' }],
    });
    expect(section).toContain('Make a Website');
    expect(section).toContain('Nail salon site');
  });
});

describe('stack-aware companion prompt', () => {
  it('includes registry defaults and an active lock', () => {
    const vapi = matchStackTool('voice agent')!;
    const prompt = buildCompanionSystemPrompt(800, 600, null, null, {
      platformLabel: 'Mac',
      lockedTool: vapi,
      askPath: advanceAskPath(null, 'voice agent', vapi),
      learnerMemorySection: buildLearnerMemoryPromptSection(null),
    });
    expect(prompt).toContain('STACK DEFAULTS');
    expect(prompt).toContain('Vapi');
    expect(prompt).toContain('ACTIVE STACK LOCK');
    expect(prompt).toContain('ACTIVE ASK PATH');
    expect(buildStackRegistryPromptSection()).toContain('Vercel');
  });
});
