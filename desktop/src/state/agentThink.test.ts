import { describe, expect, it } from 'vitest';
import {
  applyThinkToAskPath,
  extractThinkScratchpad,
} from './agentThink';
import { advanceAskPath } from './askPath';
import { matchStackTool } from './stackRegistry';
import { parseModelReply } from './companion';

describe('extractThinkScratchpad', () => {
  it('parses goal/next and leaves speech in the remainder', () => {
    const { scratchpad, remainder } = extractThinkScratchpad(`
[THINK]
goal: ship a voice agent
observe: browser on vapi.ai signup
next: click Sign up with GitHub
risk: wrong Google account
then: open Assistants
[/THINK]
Hit Sign up with GitHub right here. [POINT:M7:Sign up]
`);
    expect(scratchpad?.goal).toContain('voice agent');
    expect(scratchpad?.next).toContain('Sign up');
    expect(scratchpad?.openLoops[0]).toContain('Sign up');
    expect(remainder).toContain('Hit Sign up');
    expect(remainder).not.toContain('[THINK]');
  });
});

describe('parseModelReply + think', () => {
  it('never speaks the scratchpad', () => {
    const { spokenText, thinkScratchpad, pointTag } = parseModelReply(
      '[THINK]\ngoal: deploy\nnext: open vercel\n[/THINK] Open Vercel now. [POINT:B2:Vercel]',
    );
    expect(spokenText).toBe('Open Vercel now.');
    expect(thinkScratchpad?.goal).toBe('deploy');
    expect(pointTag?.gridCell).toBe('B2');
  });

  it('hides an incomplete think block while streaming', () => {
    const { spokenText } = parseModelReply('[THINK]\ngoal: still writing');
    expect(spokenText).toBe('');
  });
});

describe('applyThinkToAskPath', () => {
  it('stores open loops for the next turn', () => {
    let path = advanceAskPath(null, 'voice agent', matchStackTool('voice agent'));
    const { scratchpad } = extractThinkScratchpad(
      '[THINK]\ngoal: voice agent on Vapi\nnext: create Assistant\nthen: pick a voice\n[/THINK] ok',
    );
    path = applyThinkToAskPath(path, scratchpad);
    expect(path.goalInOneLine).toContain('voice agent');
    expect(path.openLoops.length).toBe(2);
  });
});
