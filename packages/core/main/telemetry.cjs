const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/**
 * Local-first event log.
 *
 * Every decision record in teachy-brain states what we believed. None of them is
 * graded against what actually happened, because nothing measures anything —
 * decision 0002 literally says "instrument it before arguing about it" and then
 * nothing instruments it. This is that instrument.
 *
 * It is deliberately local. Events append to a JSONL file in the Teachy home
 * directory and go nowhere else. There is no server, no account, no consent
 * dialog to design, and no cost that scales with users — which keeps it
 * consistent with BYOK (decision 0001). Aggregating across machines would be a
 * separate decision with a privacy story attached; this is not that.
 *
 * PRIVACY IS ENFORCED, NOT REQUESTED. Payloads are filtered through an
 * allow-list of primitive fields with a length cap. Screen content, prompts,
 * model replies, learner speech and API keys cannot end up in here even if a
 * caller passes them, because the sink drops anything not explicitly allowed.
 */

/** Fields a caller may attach to an event. Anything else is dropped. */
const ALLOWED_EVENT_FIELDS = new Set([
  'step',        // which setup step
  'courseId',
  'goalId',
  'goalIndex',
  'goalCount',
  'outcome',     // pass | partial | offTrack | checkFailed
  'failureKind', // the humanised category, never the raw error
  'durationMs',
  'attempt',
  'source',      // voice | typed | button
  'model',
  'toolId',      // stack/catalog tool id for tool_recommended — the id alone, never why
]);

/**
 * Hard cap on any string value. A field that overflows is truncated rather than
 * dropped, so a bug that starts passing prose shows up as obviously-wrong data
 * instead of silently logging a screenful of learner text.
 */
const MAX_STRING_LENGTH = 120;

function resolveTeachyHomeDirectory() {
  const overrideDirectory = process.env.TEACHY_HOME;
  if (overrideDirectory && overrideDirectory.trim().length > 0) {
    return overrideDirectory;
  }
  return path.join(os.homedir(), '.teachy');
}

function eventLogPath() {
  return path.join(resolveTeachyHomeDirectory(), 'events.jsonl');
}

/** Keeps only allow-listed, primitive, length-capped fields. */
function sanitiseEventFields(rawFields) {
  const sanitised = {};
  if (!rawFields || typeof rawFields !== 'object') {
    return sanitised;
  }

  for (const [fieldName, fieldValue] of Object.entries(rawFields)) {
    if (!ALLOWED_EVENT_FIELDS.has(fieldName)) {
      continue;
    }
    if (typeof fieldValue === 'number' && Number.isFinite(fieldValue)) {
      sanitised[fieldName] = fieldValue;
    } else if (typeof fieldValue === 'boolean') {
      sanitised[fieldName] = fieldValue;
    } else if (typeof fieldValue === 'string') {
      sanitised[fieldName] = fieldValue.slice(0, MAX_STRING_LENGTH);
    }
    // Objects, arrays, functions: dropped. Nested data is how prose escapes.
  }
  return sanitised;
}

/**
 * Appends one event. Never throws — telemetry that can break the app is worse
 * than no telemetry, and a learner mid-course must never see a failure caused by
 * measurement.
 */
function recordEvent(eventName, rawFields) {
  try {
    if (typeof eventName !== 'string' || eventName.length === 0) {
      return false;
    }

    const entry = {
      event: eventName.slice(0, MAX_STRING_LENGTH),
      at: new Date().toISOString(),
      ...sanitiseEventFields(rawFields),
    };

    const homeDirectory = resolveTeachyHomeDirectory();
    fs.mkdirSync(homeDirectory, { recursive: true });
    fs.appendFileSync(eventLogPath(), `${JSON.stringify(entry)}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  recordEvent,
  sanitiseEventFields,
  eventLogPath,
  resolveTeachyHomeDirectory,
  ALLOWED_EVENT_FIELDS,
  MAX_STRING_LENGTH,
};
