import { describe, expect, it } from 'vitest';
import { validateEdition } from '@teachy/core/src/edition/validateEdition';
import { edition } from './index';

/**
 * Runs the shared edition contract against this edition's real content.
 *
 * These rules used to live in a test file next to the B2C data, which meant the
 * B2B edition's courses were checked by nothing at all. Both editions now run the
 * identical rules — the whole reason for splitting core out.
 */
describe('B2C edition', () => {
  it('satisfies the shared edition contract', () => {
    expect(validateEdition(edition)).toEqual([]);
  });

  it('allows personal subscriptions — that is the free product', () => {
    expect(edition.features.allowPersonalAcpRuntimes).toBe(true);
    expect(edition.features.allowOpenRouterKey).toBe(true);
  });

  it('uses an app id that cannot collide with the B2B build', () => {
    // Both editions must be installable on one machine without fighting over
    // config, single-instance locks or installer identity.
    expect(edition.appId).toBe('ai.teachy.b2c');
  });
});
