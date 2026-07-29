import { describe, expect, it } from 'vitest';
import { isRuntimePermitted, permittedRuntimes } from '../../main/acp/policy.cjs';

const RUNTIMES = [
  { id: 'claude' },
  { id: 'codex' },
  { id: 'acme-agent', isCustom: true },
];

const B2C = { allowPersonalAcpRuntimes: true, allowCustomAcpHarnesses: true };
const B2B = { allowPersonalAcpRuntimes: false, allowCustomAcpHarnesses: true };

describe('ACP edition policy', () => {
  it('offers everything in an edition that allows personal subscriptions', () => {
    expect(permittedRuntimes(RUNTIMES, B2C).map((r) => r.id)).toEqual([
      'claude',
      'codex',
      'acme-agent',
    ]);
  });

  it('drops the personal runtimes when an edition forbids them', () => {
    expect(permittedRuntimes(RUNTIMES, B2B).map((r) => r.id)).toEqual(['acme-agent']);
  });

  it('keeps the company-provisioned agent, or B2B would have no backend at all', () => {
    expect(permittedRuntimes(RUNTIMES, B2B)).toHaveLength(1);
  });

  it('refuses a forbidden runtime even when it is asked for directly', () => {
    // The runtime id is persisted in localStorage and outlives any UI that hid
    // the option, so hiding it in the picker is not enforcement.
    expect(isRuntimePermitted('claude', RUNTIMES, B2B)).toBe(false);
    expect(isRuntimePermitted('claude', RUNTIMES, B2C)).toBe(true);
  });

  it('refuses a runtime that does not exist', () => {
    expect(isRuntimePermitted('made-up', RUNTIMES, B2C)).toBe(false);
  });

  it('can also disable custom harnesses', () => {
    const locked = { allowPersonalAcpRuntimes: true, allowCustomAcpHarnesses: false };
    expect(permittedRuntimes(RUNTIMES, locked).map((r) => r.id)).toEqual(['claude', 'codex']);
  });
});
