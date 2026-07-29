// Custom harnesses are hand-written JSON, so bad input is the normal case, not
// the edge case. Every rejection here is one a real person will hit.
import { describe, expect, it } from 'vitest';
import { normalizeHarness, type CustomAcpRuntime } from '../../main/acp/customHarnesses.cjs';

const VALID = {
  id: 'acme-agent',
  label: 'Acme Internal Agent',
  subscription: 'your Acme account',
  command: 'acme-agent-acp',
};

/** Narrows the success arm, failing the test with the parser's own message. */
function accepted(raw: unknown, sourceName?: string): CustomAcpRuntime {
  const result = normalizeHarness(raw, sourceName);
  if (!result.runtime) throw new Error(`expected a valid harness, got: ${result.error}`);
  return result.runtime;
}

describe('normalizeHarness', () => {
  it('accepts a minimal harness', () => {
    expect(accepted({ id: 'x', command: 'x-acp' })).toMatchObject({
      id: 'x',
      adapterCommand: 'x-acp',
      isCustom: true,
    });
  });

  it('defaults the label to the id and marks the runtime custom', () => {
    const runtime = accepted({ id: 'x', command: 'x-acp' });
    expect(runtime.label).toBe('x');
    expect(runtime.isCustom).toBe(true);
  });

  it('keeps args, which internal tools usually need', () => {
    // `company-cli acp` and `node /opt/agent.js --acp` are both far more common
    // than a purpose-built binary.
    expect(accepted({ ...VALID, args: ['acp', '--quiet'] }).adapterArgs).toEqual(['acp', '--quiet']);
  });

  it('drops non-string args rather than passing junk to spawn', () => {
    expect(accepted({ ...VALID, args: ['ok', 42, null, { a: 1 }] }).adapterArgs).toEqual(['ok']);
  });

  it('carries env for private endpoints, stringifying numbers', () => {
    const runtime = accepted({
      ...VALID,
      env: { ACME_ENDPOINT: 'https://ai.acme.internal', ACME_PORT: 8443, bad: { nested: true } },
    });
    expect(runtime.adapterEnv).toEqual({
      ACME_ENDPOINT: 'https://ai.acme.internal',
      ACME_PORT: '8443',
    });
  });

  it.each([
    ['no id', { command: 'x' }, /missing "id"/],
    ['no command', { id: 'x' }, /missing "command"/],
    ['an id with a path separator', { id: '../evil', command: 'x' }, /simple name/],
    ['an id with spaces', { id: 'my agent', command: 'x' }, /simple name/],
    ['a non-object', 'nope', /expected a JSON object/],
    ['an array', [], /expected a JSON object/],
    ['null', null, /expected a JSON object/],
  ])('rejects %s', (_label, input, expected) => {
    const { error, runtime } = normalizeHarness(input, 'test.json');
    expect(runtime).toBeUndefined();
    expect(error).toMatch(expected);
  });

  it.each(['claude', 'codex'])('refuses to shadow the built-in %s', (builtInId) => {
    const { error } = normalizeHarness({ id: builtInId, command: 'x' }, 'test.json');
    // Silently overriding a built-in would be very confusing to debug.
    expect(error).toMatch(/built-in runtime id/);
  });

  it('names the offending file in every error', () => {
    const { error } = normalizeHarness({ command: 'x' }, 'my-agent.json');
    expect(error).toMatch(/^my-agent\.json:/);
  });

  it('leaves authProbe null when none is declared', () => {
    // Teachy then reports "ready" once the command exists and lets the first real
    // turn surface any auth failure, rather than inventing a check that lies.
    expect(accepted(VALID).authProbe).toBeNull();
  });
});
