import { describe, expect, it } from 'vitest';
import { buildLockedToolPromptSection, matchStackTool } from './stackRegistry';
import { buildCompanionSystemPrompt } from './companion';

/**
 * The installed-awareness line — the one place probe data changes what the
 * coach says first. Three branches: installed (skip setup), absent (setup IS
 * the first move), unknown (no probe yet → say NOTHING, never guess).
 */

describe('buildLockedToolPromptSection installed awareness', () => {
  const vercel = matchStackTool('help me deploy my website')!;

  it('says to skip setup when the tool is installed', () => {
    const section = buildLockedToolPromptSection(vercel, null, 'installed');
    expect(section).toContain('ALREADY HAVE Vercel installed');
    expect(section).not.toContain('NOT installed');
  });

  it('makes install the first move when the tool is absent', () => {
    const section = buildLockedToolPromptSection(vercel, null, 'absent');
    expect(section).toContain('Vercel is NOT installed on this machine yet');
    expect(section).toContain('first move is getting it set up');
  });

  it('says nothing about installation when the machine was never probed', () => {
    const section = buildLockedToolPromptSection(vercel, null, null);
    expect(section).not.toContain('installed');
    // The lock itself is unchanged — grounding and why still present.
    expect(section).toContain('ACTIVE STACK LOCK — Vercel');
  });

  it('an override still wins — no installed-awareness nagging after pushback', () => {
    const section = buildLockedToolPromptSection(vercel, 'learner rejected default', 'absent');
    expect(section).toContain('ACTIVE STACK OVERRIDE');
    expect(section).not.toContain('NOT installed');
  });

  it('flows through buildCompanionSystemPrompt extras end to end', () => {
    const withState = buildCompanionSystemPrompt(1920, 1080, null, null, {
      lockedTool: vercel,
      lockedToolInstalledState: 'installed',
    });
    expect(withState).toContain('ALREADY HAVE Vercel installed');

    const withoutState = buildCompanionSystemPrompt(1920, 1080, null, null, {
      lockedTool: vercel,
    });
    expect(withoutState).not.toContain('ALREADY HAVE');
  });
});
