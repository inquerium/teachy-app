import type { TeachyEdition } from './contract';

/**
 * Every rule an edition's content must satisfy, as one reusable check.
 *
 * This used to be a test file sitting next to the B2C course data, which meant
 * B2B's content was validated by nothing. Course data is hand-transcribed, so the
 * failure mode is drift rather than a crash: a course listed with no goals renders
 * a card that does nothing when tapped, and a goal set with no course is dead
 * weight nobody notices. Both shipped at once when the Mac cut its catalog to one
 * flagship and Windows kept listing four.
 *
 * Now both editions run the identical rules against their own content — which is
 * the point of the split: shared engine, shared guarantees, different product.
 *
 * @returns human-readable problems; empty means the edition is well-formed.
 */
export function validateEdition(edition: TeachyEdition): string[] {
  const problems: string[] = [];
  const { courses, goalsByCourseId, learningOutcomesByCourseId } = edition;

  // --- identity -------------------------------------------------------------
  if (!edition.id.trim()) problems.push('edition id is empty');
  if (!edition.productName.trim()) problems.push('edition productName is empty');
  // Two editions installed side by side collide on anything shared, so the app id
  // is load-bearing rather than cosmetic.
  if (!/^[a-z0-9]+(\.[a-z0-9-]+)+$/.test(edition.appId)) {
    problems.push(`appId "${edition.appId}" is not reverse-DNS (e.g. ai.teachy.b2c)`);
  }

  // --- catalog --------------------------------------------------------------
  if (courses.length === 0) problems.push('edition ships no courses');

  const courseIds = courses.map((course) => course.id);
  if (new Set(courseIds).size !== courseIds.length) {
    problems.push('duplicate course ids in catalog');
  }

  for (const course of courses) {
    const where = `course "${course.id}"`;
    if (!course.title.trim()) problems.push(`${where}: empty title`);
    if (!course.subtitle.trim()) problems.push(`${where}: empty subtitle`);
    if (!course.description.trim()) problems.push(`${where}: empty description`);
    if (!course.glyph.trim()) problems.push(`${where}: empty glyph`);
    if (!(course.estimatedMinutes > 0)) problems.push(`${where}: estimatedMinutes must be > 0`);

    if (course.startUrl !== null) {
      let parsed: URL | null = null;
      try {
        parsed = new URL(course.startUrl);
      } catch {
        problems.push(`${where}: startUrl is not a valid absolute URL`);
      }
      if (parsed && parsed.protocol !== 'https:') {
        problems.push(`${where}: startUrl must be https`);
      }
    }

    const goals = goalsByCourseId[course.id];
    if (!goals || goals.length === 0) {
      // A listed course with no goals renders a card that does nothing.
      problems.push(`${where}: has no goals, so it cannot start`);
    }

    const outcomes = learningOutcomesByCourseId[course.id];
    if (!outcomes || outcomes.length === 0) {
      problems.push(`${where}: has no learning outcomes`);
    }
  }

  // --- goals ----------------------------------------------------------------
  const catalogIds = new Set(courseIds);
  for (const [courseId, goals] of Object.entries(goalsByCourseId)) {
    if (!catalogIds.has(courseId)) {
      problems.push(`goals exist for unlisted course "${courseId}"`);
    }

    const goalIds = goals.map((goal) => goal.id);
    if (new Set(goalIds).size !== goalIds.length) {
      // Duplicate ids let saved progress resume onto the wrong step.
      problems.push(`course "${courseId}": duplicate goal ids`);
    }

    for (const goal of goals) {
      const where = `${courseId}/${goal.id}`;
      if (!goal.title.trim()) problems.push(`${where}: empty title`);
      if (!goal.goal.trim()) problems.push(`${where}: empty goal`);
      if (!goal.outcome.trim()) problems.push(`${where}: empty outcome`);
      // coachAsk is sent verbatim as the opening turn — an empty one starts the
      // course by asking the model nothing.
      if (goal.coachAsk.trim().length <= 20) {
        problems.push(`${where}: coachAsk is too short to open a turn`);
      }
      if (!Array.isArray(goal.tips)) problems.push(`${where}: tips must be an array`);
      if (goal.doneWhen !== null && goal.doneWhen.trim().length <= 10) {
        problems.push(`${where}: doneWhen must be real vision criteria or null, never near-empty`);
      }
      if (goal.teachBackPrompt !== null && !goal.teachBackPrompt.trim()) {
        problems.push(`${where}: teachBackPrompt must be a real question or null`);
      }
    }

    // A course whose last goal advances only on the learner's word ends with no
    // verified artifact — the finish line stops meaning anything.
    const finalGoal = goals[goals.length - 1];
    if (finalGoal && finalGoal.doneWhen === null) {
      problems.push(`course "${courseId}": ends on an unverifiable goal`);
    }
  }

  return problems;
}
