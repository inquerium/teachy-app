import type { TeachyEdition } from './contract';

/**
 * A minimal, valid edition used only when core is typechecked or tested on its
 * own — core's suite covers the engine, not anybody's curriculum.
 *
 * It is deliberately real enough to pass `validateEdition`, so this file doubles
 * as the worked example of the contract and cannot silently rot: core's own test
 * asserts it validates.
 */
export const edition: TeachyEdition = {
  id: 'fixture',
  productName: 'Teachy (fixture)',
  appId: 'ai.teachy.fixture',
  courses: [
    {
      id: 'fixture-course',
      title: 'Fixture Course',
      subtitle: 'Used by core tests only.',
      description: 'A single course that exists so core can render and test without an edition.',
      estimatedMinutes: 10,
      glyph: '🧪',
      startUrl: null,
    },
  ],
  learningOutcomesByCourseId: {
    'fixture-course': ['Prove the engine renders a course without a real edition'],
  },
  goalsByCourseId: {
    'fixture-course': [
      {
        id: 'only-goal',
        title: 'Do the thing',
        goal: 'Complete the fixture step.',
        coachAsk: 'Walk me through the fixture step so the engine has a real opening turn to send.',
        doneWhen: 'The fixture artifact is visible on screen.',
        outcome: 'The fixture step is done.',
        teachBackPrompt: null,
        tips: [],
      },
    ],
  },
  features: {
    allowPersonalAcpRuntimes: true,
    allowCustomAcpHarnesses: true,
    allowOpenRouterKey: true,
  },
};

export default edition;
