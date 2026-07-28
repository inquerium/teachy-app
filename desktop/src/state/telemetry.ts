/**
 * Typed front door to the local event log.
 *
 * The event names live here rather than as loose strings at call sites, because
 * a funnel is only readable if the steps are named consistently — one typo and a
 * step silently reports zero, which reads as "nobody reached it" rather than
 * "nobody logged it". That is the worst kind of wrong number: confident.
 *
 * The main process sanitises everything anyway (electron/telemetry.cjs), so this
 * is ergonomics and consistency, not the privacy boundary.
 */

export type TelemetryEvent =
  // Key setup funnel - decision 0002 asks which step leaks.
  | 'key_setup_shown'
  | 'key_setup_step'
  | 'key_setup_opened_browser'
  | 'key_setup_clipboard_hit'
  | 'key_setup_clipboard_miss'
  | 'key_setup_validation'
  | 'key_setup_completed'
  | 'key_setup_abandoned'
  // Course funnel - decision 0004 asks whether the flagship gets finished.
  | 'course_started'
  | 'course_goal_verified'
  | 'course_goal_advanced'
  | 'course_completed'
  | 'course_exited'
  | 'course_do_it_for_me'
  | 'course_hint_requested'
  // Failures, by category only.
  | 'failure';

export interface TelemetryFields {
  /**
   * The bridge takes a loose record, and the main process is the real filter.
   * This index signature only satisfies that call; the named fields below are
   * what callers should actually use, and are the only ones the sink keeps.
   */
  [field: string]: string | number | boolean | undefined;
  step?: string;
  courseId?: string;
  goalId?: string;
  goalIndex?: number;
  goalCount?: number;
  outcome?: string;
  failureKind?: string;
  durationMs?: number;
  attempt?: number;
  source?: string;
  model?: string;
}

/**
 * Records an event. Fire-and-forget: never awaited, never throws, and a missing
 * bridge (tests, or a renderer loaded outside Electron) is a no-op rather than a
 * crash.
 */
export function recordEvent(eventName: TelemetryEvent, fields: TelemetryFields = {}): void {
  try {
    window.teachy?.recordEvent?.(eventName, fields);
  } catch {
    // Measurement must never be able to break what it measures.
  }
}

/**
 * Buckets a learner-facing failure sentence into a category.
 *
 * The sentence itself is never logged — it is generated from an Error that may
 * carry paths, IPC internals or a response body. Only which KIND of failure it
 * was is worth counting, and it is the thing decisions actually need: "keys get
 * rejected" and "OpenRouter is flaky" imply completely different fixes.
 */
export function categoriseFailure(learnerFacingMessage: string): string {
  if (/restarted/i.test(learnerFacingMessage)) return 'sidecar_restart';
  if (/didn't accept that API key|not valid/i.test(learnerFacingMessage)) return 'rejected_key';
  if (/out of credit/i.test(learnerFacingMessage)) return 'no_credit';
  if (/rate-limiting/i.test(learnerFacingMessage)) return 'rate_limited';
  if (/provider is having trouble/i.test(learnerFacingMessage)) return 'provider_down';
  if (/couldn't reach the internet/i.test(learnerFacingMessage)) return 'offline';
  if (/took too long/i.test(learnerFacingMessage)) return 'timeout';
  if (/need your OpenRouter API key/i.test(learnerFacingMessage)) return 'missing_key';
  return 'unknown';
}
