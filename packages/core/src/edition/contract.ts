/**
 * The contract every Teachy edition satisfies.
 *
 * Core is edition-agnostic: it imports `@teachy/edition`, and each app aliases
 * that to its own module at build time. B2C (open source) and B2B (closed) ship
 * different courses, branding and policy from one engine — and because the alias
 * is resolved by Vite, an edition costs nothing at runtime and is typechecked
 * like any other import.
 *
 * Adding a field here is the deliberate friction point: every edition must then
 * supply it, so a feature can't silently exist in one edition and be undefined in
 * the other.
 */

export interface CourseCatalogEntry {
  id: string;
  title: string;
  subtitle: string;
  description: string;
  estimatedMinutes: number;
  /** Simple glyph stand-in for the Mac's SF Symbol. */
  glyph: string;
  startUrl: string | null;
}

export interface CourseLearningGoal {
  id: string;
  title: string;
  goal: string;
  coachAsk: string;
  /** Natural-language completion criteria, checked by vision. Null = concept goal
   *  that advances on learner confirmation. */
  doneWhen: string | null;
  outcome: string;
  /** Soft teach-back asked after the goal passes (protégé effect). Null to keep momentum. */
  teachBackPrompt: string | null;
  tips: string[];
}

export interface EditionFeatures {
  /**
   * Whether a learner may point Teachy at their own personal Claude Pro /
   * ChatGPT subscription.
   *
   * True for B2C — that is the whole point of the borrowed-subscription feature.
   * False for B2B: an employer does not want personal subscriptions powering a
   * corporate tool, and locking the picker is what makes that enforceable rather
   * than merely discouraged.
   */
  allowPersonalAcpRuntimes: boolean;
  /**
   * Whether custom ACP harnesses (a company's own internal coding agent) may be
   * loaded from disk. On in both editions; it is how B2B gets a compliant backend.
   */
  allowCustomAcpHarnesses: boolean;
  /** Whether the OpenRouter bring-your-own-key flow is offered. */
  allowOpenRouterKey: boolean;
}

export interface TeachyEdition {
  /** Stable id — used in telemetry and to key per-edition storage. */
  id: string;
  /** Shown in the UI, the tray tooltip and the window title. */
  productName: string;
  /** Reverse-DNS app id. Must differ per edition so both can install side by side. */
  appId: string;
  courses: CourseCatalogEntry[];
  learningOutcomesByCourseId: Record<string, string[]>;
  goalsByCourseId: Record<string, CourseLearningGoal[]>;
  features: EditionFeatures;
}
