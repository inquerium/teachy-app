import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/**
 * brainService, both rungs of the ladder:
 *  - no-runtime degradation runs EVERYWHERE: with no gbrain discoverable,
 *    every operation resolves to a defined "brain off" result and
 *    brain-status names the rung. This is the nil-safe posture ported from
 *    LearnerBrainProvisioner.swift, and it must never regress.
 *  - the live integration suite runs only where a real gbrain checkout is
 *    pointed at via TEACHY_GBRAIN_BUN + TEACHY_GBRAIN_CLI (CI/dev bring-up,
 *    same env contract as the Swift provisioner). It exercises init → pack
 *    install → catalog upsert → FTS search against a real PGLite brain.
 */

const HAS_LIVE_GBRAIN = Boolean(process.env.TEACHY_GBRAIN_BUN && process.env.TEACHY_GBRAIN_CLI);

/** Re-require brainService/provisioner fresh so module state doesn't leak. */
function freshBrainService() {
  for (const modulePath of ['../main/brainService.cjs', '../main/brainProvisioner.cjs', '../main/telemetry.cjs']) {
    delete require.cache[require.resolve(modulePath)];
  }
  return require('../main/brainService.cjs');
}

let teachyHome: string;
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  teachyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'teachy-brain-'));
  process.env.TEACHY_HOME = teachyHome;
});

afterEach(() => {
  delete process.env.TEACHY_HOME;
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(teachyHome, { recursive: true, force: true });
});

describe('brainService — no-runtime degradation', () => {
  beforeEach(() => {
    for (const key of ['TEACHY_GBRAIN_BINARY', 'TEACHY_GBRAIN_BUN', 'TEACHY_GBRAIN_CLI', 'PATH']) {
      savedEnv[key] = process.env[key];
    }
    delete process.env.TEACHY_GBRAIN_BINARY;
    delete process.env.TEACHY_GBRAIN_BUN;
    delete process.env.TEACHY_GBRAIN_CLI;
    // A PATH with no gbrain on it, so resolution honestly comes up empty.
    process.env.PATH = teachyHome;
  });

  it('stays off with defined results everywhere — nothing throws, nothing hangs', async () => {
    const brainService = freshBrainService();

    await expect(brainService.initializeBrain()).resolves.toBe(false);
    expect(brainService.getStatus().state).toBe('no-runtime');

    await expect(brainService.putPage('skills/x', 'skill', {}, 'body')).resolves.toMatchObject({ ok: false, off: true });
    await expect(brainService.addLink('a', 'b', 'demonstrates')).resolves.toMatchObject({ ok: false, off: true });
    await expect(brainService.searchBrain('anything')).resolves.toEqual([]);
    await expect(brainService.listPagesByType('tool')).resolves.toEqual([]);
    await expect(
      brainService.upsertCatalogIntoBrain({ tools: [{ id: 'vapi', displayName: 'Vapi', url: 'x', triggerKeywords: [], whyWePickThis: 'y', knowledgeBrief: 'z', recommendsFor: [] }], retired: [] }),
    ).resolves.toMatchObject({ off: true });
  });
});

describe.skipIf(!HAS_LIVE_GBRAIN)('brainService — live gbrain integration', () => {
  it(
    'provisions a relocated brain, upserts the catalog, and finds it via FTS',
    async () => {
      const brainService = freshBrainService();

      await expect(brainService.initializeBrain()).resolves.toBe(true);
      const status = brainService.getStatus();
      expect(status.state).toBe('live');
      // GBRAIN_HOME is a parent dir — the store must be INSIDE ~/.teachy/brain,
      // never at ~/.gbrain (the company-brain collision, decision 0009).
      expect(status.storePath).toBe(path.join(teachyHome, 'brain', '.gbrain'));
      expect(fs.existsSync(path.join(teachyHome, 'brain', '.gbrain', 'brain.pglite'))).toBe(true);

      const config = JSON.parse(fs.readFileSync(path.join(teachyHome, 'brain', '.gbrain', 'config.json'), 'utf8'));
      expect(config.schema_pack).toBe('teachy-learner-v1');
      expect(config.embedding_disabled).toBe(true);

      const upsert = await brainService.upsertCatalogIntoBrain({
        tools: [
          {
            id: 'vapi',
            displayName: 'Vapi',
            url: 'https://vapi.ai',
            category: 'voice',
            triggerKeywords: ['voice agent'],
            whyWePickThis: 'Default for voice.',
            knowledgeBrief: 'Vapi is a developer platform for building voice AI agents that make real phone calls.',
            recommendsFor: ['skills/voice-agents'],
          },
        ],
        retired: [],
      });
      expect(upsert).toMatchObject({ upserted: 1 });

      const pages = await brainService.listPagesByType('catalog-tool');
      expect(pages.map((page: { slug: string }) => page.slug)).toContain('catalog/vapi');

      const hits = await brainService.searchBrain('voice agent');
      expect(hits.map((hit: { slug: string }) => hit.slug)).toContain('catalog/vapi');

      // Wipe-and-rebuild: the catalog class is a view, so a lost brain comes
      // back from the next sync (decision 0019's loss story).
      fs.rmSync(path.join(teachyHome, 'brain'), { recursive: true, force: true });
      const rebuilt = freshBrainService();
      await expect(rebuilt.initializeBrain()).resolves.toBe(true);
      const reupsert = await rebuilt.upsertCatalogIntoBrain({
        tools: [
          {
            id: 'vapi',
            displayName: 'Vapi',
            url: 'https://vapi.ai',
            category: 'voice',
            triggerKeywords: ['voice agent'],
            whyWePickThis: 'Default for voice.',
            knowledgeBrief: 'Vapi is a developer platform for building voice AI agents that make real phone calls.',
            recommendsFor: [],
          },
        ],
        retired: [],
      });
      expect(reupsert).toMatchObject({ upserted: 1 });
    },
    240_000,
  );
});
