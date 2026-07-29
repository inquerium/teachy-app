const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { resolveTeachyHomeDirectory } = require('./telemetry.cjs');
const { parseToolPage, validateToolPage, toStackRegistryEntry } = require('./toolPageFormat.cjs');

/**
 * Syncs the central tool catalog (teachy-releases/tools/*.md) into
 * ~/.teachy/catalog/ — the same publish-then-raw-fetch loop courses already
 * use (CoursesManager.autoUpdateInstalledCoursesFromSources), with one
 * addition: every file is verified against the sha256 the publisher stamped
 * into tools/index.json before it is allowed to land on disk. That
 * authenticates the TRANSFER, not the publisher (decision 0021 names real
 * signing as future work).
 *
 * Failure posture mirrors the course loop: offline or a bad file keeps the
 * local copy untouched and tries again next sync. A tool that disappears from
 * the index is TOMBSTONED (retiredAt stamp, file kept), never deleted — the
 * brain's history stays intact and un-retiring is a no-op sync.
 *
 * No Electron imports — plain Node, so vitest can exercise the whole module
 * against fixture directories and an injected fetch.
 */

const DEFAULT_BASE_URL = 'https://raw.githubusercontent.com/VedSoni-dev/teachy-releases/main';
const SYNC_INTERVAL_MS = 24 * 60 * 60 * 1000;

function catalogDirectory() {
  return path.join(resolveTeachyHomeDirectory(), 'catalog');
}

function catalogToolsDirectory() {
  return path.join(catalogDirectory(), 'tools');
}

function catalogStatePath() {
  return path.join(catalogDirectory(), 'catalog-state.json');
}

function loadState() {
  try {
    if (fs.existsSync(catalogStatePath())) {
      return JSON.parse(fs.readFileSync(catalogStatePath(), 'utf8'));
    }
  } catch (loadError) {
    console.error('[catalog-sync] unreadable state file, starting fresh:', loadError.message);
  }
  return { lastSyncAt: null, tools: {} };
}

/** Same atomic write shape as macHost's saveJsonFileAtomic. */
function saveFileAtomic(filePath, contents) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.tmp`;
  fs.writeFileSync(temporaryPath, contents);
  fs.renameSync(temporaryPath, filePath);
}

function sha256Hex(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

/**
 * One sync pass. Returns a summary — never throws for per-file problems, only
 * reports them; a failure to even fetch the index reports { ok: false }.
 *
 * @param {object} [options]
 * @param {string} [options.baseUrl]    raw-content root of teachy-releases
 * @param {Function} [options.fetchImpl] injectable fetch for tests
 */
async function syncToolCatalog(options = {}) {
  const baseUrl = (options.baseUrl ?? process.env.TEACHY_CATALOG_BASE_URL ?? DEFAULT_BASE_URL).replace(/\/$/, '');
  const fetchImpl = options.fetchImpl ?? fetch;
  const state = loadState();
  const summary = { ok: false, fetched: 0, unchanged: 0, rejected: 0, retired: 0, error: null };

  let index;
  try {
    const indexResponse = await fetchImpl(`${baseUrl}/tools/index.json`);
    if (!indexResponse.ok) {
      throw new Error(`index.json fetch failed with HTTP ${indexResponse.status}`);
    }
    index = await indexResponse.json();
  } catch (fetchError) {
    summary.error = fetchError.message;
    console.error('[catalog-sync] offline or index unavailable — keeping local catalog:', fetchError.message);
    return summary;
  }

  const indexedTools = Array.isArray(index?.tools) ? index.tools : [];
  const seenToolIds = new Set();

  for (const entry of indexedTools) {
    const toolId = String(entry?.id ?? '');
    const expectedSha = String(entry?.sha256 ?? '');
    if (!/^[a-z0-9][a-z0-9-]*$/.test(toolId) || !/^[0-9a-f]{64}$/.test(expectedSha)) {
      summary.rejected += 1;
      console.error('[catalog-sync] malformed index entry rejected:', JSON.stringify(entry).slice(0, 120));
      continue;
    }
    seenToolIds.add(toolId);

    const known = state.tools[toolId];
    const localPath = path.join(catalogToolsDirectory(), `${toolId}.md`);
    if (known && known.sha256 === expectedSha && fs.existsSync(localPath) && !known.retiredAt) {
      summary.unchanged += 1;
      continue;
    }

    try {
      const fileResponse = await fetchImpl(`${baseUrl}/tools/${toolId}.md`);
      if (!fileResponse.ok) {
        throw new Error(`HTTP ${fileResponse.status}`);
      }
      const fileBuffer = Buffer.from(await fileResponse.arrayBuffer());
      const actualSha = sha256Hex(fileBuffer);
      if (actualSha !== expectedSha) {
        summary.rejected += 1;
        console.error(`[catalog-sync] ${toolId}.md sha256 mismatch — rejected (expected ${expectedSha.slice(0, 12)}…, got ${actualSha.slice(0, 12)}…)`);
        continue;
      }
      // Parse before landing: a page the app cannot read is worse than the
      // stale one it would replace.
      const page = parseToolPage(fileBuffer.toString('utf8'));
      const problems = validateToolPage(page, toolId);
      if (problems.length > 0) {
        summary.rejected += 1;
        console.error(`[catalog-sync] ${toolId}.md invalid — rejected:`, problems.join('; '));
        continue;
      }

      saveFileAtomic(localPath, fileBuffer);
      state.tools[toolId] = { sha256: expectedSha, syncedAt: new Date().toISOString() };
      summary.fetched += 1;
    } catch (fileError) {
      summary.rejected += 1;
      console.error(`[catalog-sync] ${toolId}.md fetch failed — keeping local copy:`, fileError.message);
    }
  }

  // Tombstone: known locally, gone from the index. Status flip, never delete.
  for (const [toolId, known] of Object.entries(state.tools)) {
    if (!seenToolIds.has(toolId) && !known.retiredAt) {
      known.retiredAt = new Date().toISOString();
      summary.retired += 1;
      console.log(`[catalog-sync] ${toolId} retired from the central catalog (file kept)`);
    }
  }

  state.lastSyncAt = new Date().toISOString();
  saveFileAtomic(catalogStatePath(), JSON.stringify(state, null, 2));
  summary.ok = true;
  return summary;
}

/** Sync only when the last successful pass is older than the cadence. */
async function syncToolCatalogIfStale(options = {}) {
  const intervalMs = options.intervalMs ?? SYNC_INTERVAL_MS;
  const state = loadState();
  if (state.lastSyncAt && Date.now() - Date.parse(state.lastSyncAt) < intervalMs) {
    return { ok: true, skipped: 'fresh', lastSyncAt: state.lastSyncAt };
  }
  return syncToolCatalog(options);
}

/**
 * The read side: parsed, registry-shaped tools from the synced catalog.
 * `source: 'none'` tells the caller to keep its compiled-in fallback — the
 * bundled stackRegistry.json the renderer already imports IS the offline copy,
 * so no second bundled artifact exists to drift.
 */
function getToolCatalog() {
  const state = loadState();
  const tools = [];
  const retired = [];

  for (const [toolId, known] of Object.entries(state.tools)) {
    if (known.retiredAt) {
      retired.push(toolId);
      continue;
    }
    const localPath = path.join(catalogToolsDirectory(), `${toolId}.md`);
    try {
      const page = parseToolPage(fs.readFileSync(localPath, 'utf8'));
      if (validateToolPage(page, toolId).length > 0) {
        continue;
      }
      tools.push({
        ...toStackRegistryEntry(page),
        category: page.frontmatter.category ?? null,
        platforms: page.frontmatter.platforms ?? [],
        freeTier: page.frontmatter.free_tier === true,
        detectApps: page.frontmatter.detect_apps ?? [],
        detectBundleIds: page.frontmatter.detect_bundle_ids ?? [],
        detectClis: page.frontmatter.detect_clis ?? [],
        recommendsFor: page.frontmatter.recommends_for ?? [],
      });
    } catch {
      // Missing or unreadable file: skip; next sync will re-fetch it.
    }
  }

  tools.sort((a, b) => a.id.localeCompare(b.id));
  return {
    source: tools.length > 0 ? 'synced' : 'none',
    lastSyncAt: state.lastSyncAt,
    tools,
    retired,
  };
}

module.exports = {
  syncToolCatalog,
  syncToolCatalogIfStale,
  getToolCatalog,
  catalogDirectory,
  DEFAULT_BASE_URL,
  SYNC_INTERVAL_MS,
};
