import { describe, expect, it } from 'vitest';
import { FREE_TIER_DEFAULT_MODEL_ID, OPENROUTER_MODEL_OPTIONS } from './openRouterModels';
import { DEFAULT_CHAT_MODEL } from './models';

/**
 * Live check against OpenRouter. Skipping would let invented IDs ship again —
 * the known-issues P0 was exactly that. Network failure fails the test so CI
 * cannot silently go green.
 */
describe('OPENROUTER_MODEL_OPTIONS vs live OpenRouter /models', () => {
  it('keeps the free-tier default aligned with models.ts', () => {
    expect(FREE_TIER_DEFAULT_MODEL_ID).toBe(DEFAULT_CHAT_MODEL);
    expect(OPENROUTER_MODEL_OPTIONS[0]?.id).toBe(DEFAULT_CHAT_MODEL);
  });

  it('lists only model IDs that exist on OpenRouter right now', async () => {
    const response = await fetch('https://openrouter.ai/api/v1/models', {
      headers: { Accept: 'application/json' },
    });
    expect(response.ok, `OpenRouter /models returned ${response.status}`).toBe(true);

    const payload = (await response.json()) as { data?: Array<{ id: string }> };
    const liveIds = new Set((payload.data ?? []).map((model) => model.id));
    expect(liveIds.size).toBeGreaterThan(0);

    const missing = OPENROUTER_MODEL_OPTIONS.map((option) => option.id).filter(
      (modelId) => !liveIds.has(modelId),
    );
    expect(missing, `drop or rename these — they are not on OpenRouter: ${missing.join(', ')}`).toEqual(
      [],
    );
  }, 20_000);
});
