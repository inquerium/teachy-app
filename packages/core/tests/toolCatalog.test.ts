import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/**
 * The central tool catalog, end to end at the module level: the page format
 * both the publisher and the app parse with, and the sync loop that fetches
 * hash-verified pages into ~/.teachy/catalog/. Runs against a temp
 * TEACHY_HOME and an injected fetch — no network, no Electron.
 */

const { parseToolPage, validateToolPage, toStackRegistryEntry } = require('../main/toolPageFormat.cjs');

const VALID_PAGE = `---
tool_id: vapi
display_name: Vapi
url: "https://vapi.ai"
category: voice
platforms: [web]
free_tier: true
trigger_keywords: [voice agent, phone agent]
why: "Teachy's default for voice."
detect_clis: []
recommends_for: [skills/voice-agents]
---

# Vapi

Vapi is a developer platform for building voice AI agents that make and receive real phone calls.
`;

describe('toolPageFormat', () => {
  it('parses frontmatter scalars, quoted strings, booleans and flow arrays', () => {
    const page = parseToolPage(VALID_PAGE);
    expect(page.frontmatter.tool_id).toBe('vapi');
    expect(page.frontmatter.url).toBe('https://vapi.ai');
    expect(page.frontmatter.free_tier).toBe(true);
    expect(page.frontmatter.trigger_keywords).toEqual(['voice agent', 'phone agent']);
    expect(page.body).toContain('developer platform');
    expect(validateToolPage(page, 'vapi')).toEqual([]);
  });

  it('flattens to the StackTool shape with the leading heading dropped', () => {
    const entry = toStackRegistryEntry(parseToolPage(VALID_PAGE));
    expect(entry).toMatchObject({ id: 'vapi', displayName: 'Vapi', whyWePickThis: "Teachy's default for voice." });
    expect(entry.knowledgeBrief.startsWith('Vapi is a developer platform')).toBe(true);
  });

  it('rejects block scalars — the mini-YAML trap that silently empties gbrain pages', () => {
    const withBlockScalar = VALID_PAGE.replace('why: "Teachy\'s default for voice."', 'why: |\n  multi-line');
    expect(() => parseToolPage(withBlockScalar)).toThrow(/block scalars|nested/i);
  });

  it('reports missing required fields and file-name mismatches instead of guessing', () => {
    const page = parseToolPage(VALID_PAGE.replace('category: voice\n', ''));
    expect(validateToolPage(page, 'other-id').join(' ')).toMatch(/category/);
    expect(validateToolPage(page, 'other-id').join(' ')).toMatch(/does not match/);
  });
});

describe('catalogSync', () => {
  let teachyHome: string;
  let catalogSync: typeof import('../main/catalogSync.cjs');

  const sha = (text: string) => crypto.createHash('sha256').update(text).digest('hex');

  function fetchFromMap(files: Record<string, string>) {
    return async (url: string) => {
      const key = Object.keys(files).find((suffix) => url.endsWith(suffix));
      if (!key) {
        return { ok: false, status: 404 } as Response;
      }
      const body = files[key];
      return {
        ok: true,
        status: 200,
        json: async () => JSON.parse(body),
        arrayBuffer: async () => Uint8Array.from(Buffer.from(body)).buffer,
      } as unknown as Response;
    };
  }

  beforeEach(() => {
    teachyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'teachy-catalog-'));
    process.env.TEACHY_HOME = teachyHome;
    catalogSync = require('../main/catalogSync.cjs');
  });

  afterEach(() => {
    delete process.env.TEACHY_HOME;
    fs.rmSync(teachyHome, { recursive: true, force: true });
  });

  it('fetches hash-verified pages and serves them registry-shaped', async () => {
    const index = JSON.stringify({ tools: [{ id: 'vapi', file: 'tools/vapi.md', sha256: sha(VALID_PAGE) }] });
    const summary = await catalogSync.syncToolCatalog({
      baseUrl: 'https://example.test',
      fetchImpl: fetchFromMap({ '/tools/index.json': index, '/tools/vapi.md': VALID_PAGE }),
    });
    expect(summary).toMatchObject({ ok: true, fetched: 1, rejected: 0 });

    const catalog = catalogSync.getToolCatalog();
    expect(catalog.source).toBe('synced');
    expect(catalog.tools).toHaveLength(1);
    expect(catalog.tools[0]).toMatchObject({
      id: 'vapi',
      displayName: 'Vapi',
      detectClis: [],
      recommendsFor: ['skills/voice-agents'],
    });
  });

  it('rejects a page whose bytes do not match the published sha256', async () => {
    const tampered = VALID_PAGE.replace('voice AI agents', 'EVIL PAYLOAD');
    const index = JSON.stringify({ tools: [{ id: 'vapi', file: 'tools/vapi.md', sha256: sha(VALID_PAGE) }] });
    const summary = await catalogSync.syncToolCatalog({
      baseUrl: 'https://example.test',
      fetchImpl: fetchFromMap({ '/tools/index.json': index, '/tools/vapi.md': tampered }),
    });
    expect(summary).toMatchObject({ ok: true, fetched: 0, rejected: 1 });
    expect(catalogSync.getToolCatalog().source).toBe('none');
    expect(fs.existsSync(path.join(teachyHome, 'catalog', 'tools', 'vapi.md'))).toBe(false);
  });

  it('keeps the local catalog untouched when offline', async () => {
    const index = JSON.stringify({ tools: [{ id: 'vapi', file: 'tools/vapi.md', sha256: sha(VALID_PAGE) }] });
    await catalogSync.syncToolCatalog({
      baseUrl: 'https://example.test',
      fetchImpl: fetchFromMap({ '/tools/index.json': index, '/tools/vapi.md': VALID_PAGE }),
    });

    const offline = await catalogSync.syncToolCatalog({
      baseUrl: 'https://example.test',
      fetchImpl: async () => {
        throw new Error('network is down');
      },
    });
    expect(offline.ok).toBe(false);
    expect(catalogSync.getToolCatalog().tools).toHaveLength(1);
  });

  it('tombstones a tool removed from the index — file kept, served as retired', async () => {
    const index = JSON.stringify({ tools: [{ id: 'vapi', file: 'tools/vapi.md', sha256: sha(VALID_PAGE) }] });
    await catalogSync.syncToolCatalog({
      baseUrl: 'https://example.test',
      fetchImpl: fetchFromMap({ '/tools/index.json': index, '/tools/vapi.md': VALID_PAGE }),
    });

    const emptyIndex = JSON.stringify({ tools: [] });
    const summary = await catalogSync.syncToolCatalog({
      baseUrl: 'https://example.test',
      fetchImpl: fetchFromMap({ '/tools/index.json': emptyIndex }),
    });
    expect(summary.retired).toBe(1);

    const catalog = catalogSync.getToolCatalog();
    expect(catalog.retired).toEqual(['vapi']);
    expect(catalog.tools).toHaveLength(0);
    expect(fs.existsSync(path.join(teachyHome, 'catalog', 'tools', 'vapi.md'))).toBe(true);
  });
});
