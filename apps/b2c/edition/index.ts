/**
 * The B2C edition — Teachy as shipped to the public, open source.
 *
 * Core imports this through the `@teachy/edition` alias, which each app's Vite
 * config points at its own module. Everything that legitimately differs between
 * the free product and the enterprise one lives here; everything else is shared.
 */
import type { TeachyEdition } from '@teachy/core/src/edition/contract';
import { BUNDLED_COURSES, LEARNING_OUTCOMES_BY_COURSE_ID } from './courses';
import { GOALS_BY_COURSE_ID } from './goals';

export const edition: TeachyEdition = {
  id: 'b2c',
  productName: 'Teachy',
  appId: 'ai.teachy.b2c',
  courses: BUNDLED_COURSES,
  learningOutcomesByCourseId: LEARNING_OUTCOMES_BY_COURSE_ID,
  goalsByCourseId: GOALS_BY_COURSE_ID,
  features: {
    // The whole point of the borrowed-subscription feature: someone already
    // paying for Claude Pro or ChatGPT Plus shouldn't also fund OpenRouter.
    allowPersonalAcpRuntimes: true,
    allowCustomAcpHarnesses: true,
    allowOpenRouterKey: true,
  },
};

export default edition;
