/**
 * Course goal sequences, supplied by whichever edition is being built.
 * See the note in courseCatalog.ts — same reason this path did not move.
 */
import { edition } from '@teachy/edition';

export type { CourseLearningGoal } from '../edition/contract';

export const GOALS_BY_COURSE_ID = edition.goalsByCourseId;
