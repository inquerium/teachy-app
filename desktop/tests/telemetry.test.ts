import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/**
 * Telemetry has exactly two ways to be worse than nothing:
 *
 *   1. It leaks something it should never have seen. This app watches the
 *      learner's screen and hears them talk — an event log that can absorb
 *      arbitrary payloads is one careless caller away from being a transcript.
 *   2. It breaks the app. A learner mid-course must never hit a failure caused
 *      by measurement.
 *
 * Both are enforced in the sink rather than requested of callers, and both are
 * tested here. Everything runs against TEACHY_HOME pointed at a temp directory,
 * so no test can touch a real event log.
 */

type TelemetryModule = {
  recordEvent: (eventName: string, fields?: unknown) => boolean;
  sanitiseEventFields: (fields: unknown) => Record<string, unknown>;
  eventLogPath: () => string;
  MAX_STRING_LENGTH: number;
};

let telemetry: TelemetryModule;
let temporaryHome: string;
let previousTeachyHome: string | undefined;

beforeEach(() => {
  previousTeachyHome = process.env.TEACHY_HOME;
  temporaryHome = fs.mkdtempSync(path.join(os.tmpdir(), 'teachy-telemetry-'));
  process.env.TEACHY_HOME = temporaryHome;
  telemetry = require('../electron/telemetry.cjs') as TelemetryModule;
});

afterEach(() => {
  if (previousTeachyHome === undefined) {
    delete process.env.TEACHY_HOME;
  } else {
    process.env.TEACHY_HOME = previousTeachyHome;
  }
  fs.rmSync(temporaryHome, { recursive: true, force: true });
});

function readLoggedEvents(): Array<Record<string, unknown>> {
  const logPath = telemetry.eventLogPath();
  if (!fs.existsSync(logPath)) return [];
  return fs
    .readFileSync(logPath, 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line));
}

describe('event recording', () => {
  it('writes one JSON object per line, with a name and a timestamp', () => {
    telemetry.recordEvent('key_setup_started', { step: 'why' });
    telemetry.recordEvent('key_setup_completed', { step: 'done' });

    const events = readLoggedEvents();
    expect(events).toHaveLength(2);
    expect(events[0].event).toBe('key_setup_started');
    expect(events[0].step).toBe('why');
    expect(typeof events[0].at).toBe('string');
    expect(() => new Date(events[0].at as string).toISOString()).not.toThrow();
  });

  it('appends rather than overwriting, so history survives restarts', () => {
    telemetry.recordEvent('a');
    telemetry.recordEvent('b');
    telemetry.recordEvent('c');
    expect(readLoggedEvents().map((event) => event.event)).toEqual(['a', 'b', 'c']);
  });

  it('creates the Teachy home directory when it does not exist yet', () => {
    fs.rmSync(temporaryHome, { recursive: true, force: true });
    expect(telemetry.recordEvent('first_run')).toBe(true);
    expect(readLoggedEvents()).toHaveLength(1);
  });

  it('honours TEACHY_HOME so it never writes to a real learner log', () => {
    telemetry.recordEvent('scoped');
    expect(telemetry.eventLogPath().startsWith(temporaryHome)).toBe(true);
  });
});

describe('privacy is enforced by the sink, not asked of callers', () => {
  it('drops every field outside the allow-list', () => {
    telemetry.recordEvent('coach_turn', {
      courseId: 'build-a-website',
      screenshotJpegBase64: '/9j/4AAQSkZJRgABAQ...',
      apiKey: 'sk-or-v1-0123456789abcdef0123456789abcdef',
      transcript: 'um so I think my website should be about my band',
      modelReply: 'Click the green button, here [POINT:M7:the button]',
      prompt: 'You are Teachy - a real person sitting next to them',
    });

    const [event] = readLoggedEvents();
    expect(event.courseId).toBe('build-a-website');

    const serialised = JSON.stringify(event);
    for (const secret of ['9j/4AAQ', 'sk-or-', 'my band', 'POINT:M7', 'You are Teachy']) {
      expect(serialised, `leaked "${secret}"`).not.toContain(secret);
    }
    expect(Object.keys(event).sort()).toEqual(['at', 'courseId', 'event']);
  });

  it('drops nested objects and arrays, which is how prose escapes an allow-list', () => {
    const sanitised = telemetry.sanitiseEventFields({
      courseId: { toString: 'build-a-website', secret: 'learner said something' },
      goalId: ['intake', 'and a whole transcript'],
    });
    expect(sanitised).toEqual({});
  });

  it('truncates an over-long string instead of logging a screenful of text', () => {
    const longText = 'x'.repeat(5000);
    const sanitised = telemetry.sanitiseEventFields({ failureKind: longText });
    expect((sanitised.failureKind as string).length).toBe(telemetry.MAX_STRING_LENGTH);
  });

  it('records the failure category, never the raw error text', () => {
    // The categories come from failureMessages.ts. The raw Error is exactly the
    // thing that carries file paths, IPC internals and sometimes response bodies.
    telemetry.recordEvent('coach_turn_failed', {
      failureKind: 'rejected_key',
      rawError: "Error invoking remote method 'sidecar:send': ECONNREFUSED 127.0.0.1:443",
    });
    const serialised = JSON.stringify(readLoggedEvents()[0]);
    expect(serialised).toContain('rejected_key');
    expect(serialised).not.toContain('ECONNREFUSED');
    expect(serialised).not.toContain('remote method');
  });
});

describe('telemetry can never break the app', () => {
  it('returns false instead of throwing on a nameless event', () => {
    expect(telemetry.recordEvent('')).toBe(false);
    expect(telemetry.recordEvent(undefined as unknown as string)).toBe(false);
  });

  it('survives junk in place of the fields object', () => {
    for (const junk of [null, undefined, 42, 'a string', [1, 2, 3]]) {
      expect(() => telemetry.recordEvent('odd_input', junk)).not.toThrow();
    }
  });

  it('returns false rather than throwing when the log cannot be written', () => {
    // A directory where the file should be: writing is impossible, and the app
    // must shrug rather than surface an error to someone mid-course.
    const logPath = telemetry.eventLogPath();
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.rmSync(logPath, { force: true });
    fs.mkdirSync(logPath);

    expect(() => telemetry.recordEvent('blocked')).not.toThrow();
    expect(telemetry.recordEvent('blocked')).toBe(false);
  });
});
