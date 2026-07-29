import { describe, expect, it } from 'vitest';
import { validateEdition } from './validateEdition';
import { edition as fixture } from './fixtureEdition';
import type { TeachyEdition } from './contract';

/** A deep-ish clone so each case can break one rule without leaking into the next. */
function mutate(change: (draft: TeachyEdition) => void): TeachyEdition {
  const draft: TeachyEdition = JSON.parse(JSON.stringify(fixture));
  change(draft);
  return draft;
}

describe('validateEdition', () => {
  it('accepts the fixture edition', () => {
    // Doubles as a check that the worked example in fixtureEdition.ts stays valid.
    expect(validateEdition(fixture)).toEqual([]);
  });

  it('rejects a course with no goals — the card would do nothing when tapped', () => {
    const problems = validateEdition(mutate((draft) => { draft.goalsByCourseId = {}; }));
    expect(problems.join(' ')).toMatch(/has no goals/);
  });

  it('rejects goals left behind for a course that was cut from the catalog', () => {
    const problems = validateEdition(
      mutate((draft) => { draft.goalsByCourseId.ghost = draft.goalsByCourseId['fixture-course']; }),
    );
    expect(problems.join(' ')).toMatch(/unlisted course "ghost"/);
  });

  it('rejects a course with no learning outcomes', () => {
    const problems = validateEdition(mutate((draft) => { draft.learningOutcomesByCourseId = {}; }));
    expect(problems.join(' ')).toMatch(/no learning outcomes/);
  });

  it('rejects duplicate course ids', () => {
    const problems = validateEdition(
      mutate((draft) => { draft.courses.push({ ...draft.courses[0] }); }),
    );
    expect(problems.join(' ')).toMatch(/duplicate course ids/);
  });

  it('rejects duplicate goal ids — saved progress could resume onto the wrong step', () => {
    const problems = validateEdition(
      mutate((draft) => {
        const goals = draft.goalsByCourseId['fixture-course'];
        goals.push({ ...goals[0], doneWhen: 'still a real completion criterion here' });
      }),
    );
    expect(problems.join(' ')).toMatch(/duplicate goal ids/);
  });

  it('rejects a coachAsk too short to open a turn', () => {
    const problems = validateEdition(
      mutate((draft) => { draft.goalsByCourseId['fixture-course'][0].coachAsk = 'go'; }),
    );
    expect(problems.join(' ')).toMatch(/coachAsk is too short/);
  });

  it('rejects a course that ends on a goal nothing can verify', () => {
    const problems = validateEdition(
      mutate((draft) => { draft.goalsByCourseId['fixture-course'][0].doneWhen = null; }),
    );
    expect(problems.join(' ')).toMatch(/ends on an unverifiable goal/);
  });

  it('rejects a non-https startUrl', () => {
    const problems = validateEdition(
      mutate((draft) => { draft.courses[0].startUrl = 'http://example.com'; }),
    );
    expect(problems.join(' ')).toMatch(/startUrl must be https/);
  });

  it('rejects an appId that is not reverse-DNS', () => {
    // Two editions on one machine collide on anything shared if this is sloppy.
    const problems = validateEdition(mutate((draft) => { draft.appId = 'teachy'; }));
    expect(problems.join(' ')).toMatch(/reverse-DNS/);
  });
});
