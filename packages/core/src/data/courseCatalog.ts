/**
 * Course catalog, supplied by whichever edition is being built.
 *
 * Kept at this path on purpose: every consumer (LearnTab, SkillsTab, PortfolioTab,
 * ProgressTab, useCourseSession) already imports from here, so the edition split
 * cost them no changes at all. `@teachy/edition` is a Vite/vitest alias each app
 * points at its own module.
 */
import { edition } from '@teachy/edition';

export type { CourseCatalogEntry } from '../edition/contract';

export const BUNDLED_COURSES = edition.courses;

/** What the learner walks away able to do. */
export const LEARNING_OUTCOMES_BY_COURSE_ID = edition.learningOutcomesByCourseId;
