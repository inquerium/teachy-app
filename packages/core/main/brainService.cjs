const { provisionBrain, runProcess, brainStoreDirectory } = require('./brainProvisioner.cjs');

/**
 * The ONE writer/reader for the consumer brain. Every gbrain CLI call in the
 * app funnels through this module's serialized queue — PGLite is a
 * single-writer store and a warm CLI call costs ~1.4s (measured, Phase 0), so
 * concurrent spawns would both corrupt and pile up. Nothing user-facing ever
 * awaits this module; callers fire-and-forget or read the in-memory caches.
 *
 * Degradation contract (mirrors NoOpGBrainClient.swift): before provisioning
 * succeeds — or if it never does — every operation resolves to a defined
 * "brain off" result instead of throwing. getStatus() always says which rung
 * of the ladder is active; the settings card renders exactly that (never
 * silent, decision 0017).
 *
 * CLI contracts (verified live at pin 1057bf43 / v0.42.67.0):
 *   put <slug>          composed doc on stdin; SUCCESS = JSON ack, NOT exit code
 *   link a b --link-type t   idempotent; exit 1 when either page is missing
 *   search <q>          score-prefixed lines `[0.39] slug -- snippet`
 *   list --type t       TSV `slug\ttype\tdate\ttitle`
 *   frontmatter_links do NOT materialize edges — this module draws every edge.
 */

/** null until provisioning succeeds; a promise while it is in flight. */
let launchDescriptor = null;
let provisioningPromise = null;

/** Serialized CLI queue — each operation chains on the previous one. */
let operationQueue = Promise.resolve();

const status = {
  state: 'off', // off | provisioning | live | no-runtime | error
  detail: 'brain has not been started',
  lastError: null,
  catalogPagesUpserted: 0,
  storePath: null,
};

function getStatus() {
  return { ...status };
}

/** Starts provisioning once; safe to call repeatedly. Resolves to live-ness. */
function initializeBrain() {
  if (!provisioningPromise) {
    status.state = 'provisioning';
    status.detail = 'resolving gbrain runtime';
    provisioningPromise = provisionBrain().then((descriptor) => {
      launchDescriptor = descriptor;
      if (descriptor) {
        status.state = 'live';
        status.detail = 'consumer brain is live';
        status.storePath = brainStoreDirectory();
      } else {
        status.state = 'no-runtime';
        status.detail = 'no gbrain runtime found — recommendations run from the catalog alone';
      }
      return Boolean(descriptor);
    });
  }
  return provisioningPromise;
}

function enqueue(operation) {
  const chained = operationQueue.then(operation, operation);
  // The queue itself must survive a failed operation.
  operationQueue = chained.then(
    () => undefined,
    () => undefined,
  );
  return chained;
}

async function runGBrain(args, stdin = null) {
  const ready = await initializeBrain();
  if (!ready) {
    return { off: true, code: -1, stdout: '', stderr: 'brain is off' };
  }
  const { binaryPath, prefixArguments, brainHome } = launchDescriptor;
  const result = await runProcess(binaryPath, [...prefixArguments, ...args], {
    cwd: brainHome,
    env: { ...process.env, GBRAIN_HOME: brainHome },
    stdin,
  });
  return { off: false, ...result };
}

/**
 * Frontmatter scalar quoting — same rules as GBrainClient.swift yamlScalar:
 * quote when the mini-YAML parser could misread, leave plain words bare.
 */
function yamlScalar(raw) {
  const value = String(raw);
  const needsQuoting =
    value.length === 0 ||
    /[:#"'[\]{}]/.test(value) ||
    value.startsWith(' ') ||
    value.endsWith(' ');
  if (!needsQuoting) {
    return value;
  }
  return `"${value.replace(/"/g, '\\"')}"`;
}

/** Flow array in the dialect the pack (and Phase 0 spike) verified. */
function yamlFlowArray(items) {
  return `[${items.map((item) => yamlScalar(item)).join(', ')}]`;
}

/**
 * Writes a typed page. Deterministic key order (sorted, like the Swift
 * client) so re-writing identical content is byte-identical and gbrain skips
 * it. Values may be scalars or arrays. Success = the JSON ack came back with
 * our slug — put's exit code is NOT trustworthy (Phase 0).
 */
function putPage(slug, pageType, frontmatter, bodyMarkdown) {
  return enqueue(async () => {
    let document = `---\ntype: ${yamlScalar(pageType)}\n`;
    for (const key of Object.keys(frontmatter).sort()) {
      const value = frontmatter[key];
      if (value == null) continue;
      document += Array.isArray(value)
        ? `${key}: ${yamlFlowArray(value)}\n`
        : `${key}: ${yamlScalar(value)}\n`;
    }
    document += `---\n\n${bodyMarkdown}\n`;

    const result = await runGBrain(['put', slug], document);
    if (result.off) {
      return { ok: false, off: true };
    }
    try {
      const ack = JSON.parse(result.stdout);
      const ok = ack?.slug === slug;
      if (!ok) {
        status.lastError = `put ${slug}: unexpected ack ${result.stdout.slice(0, 120)}`;
      }
      return { ok, ack };
    } catch {
      status.lastError = `put ${slug}: ${result.stderr.slice(0, 200) || 'no JSON ack'}`;
      return { ok: false };
    }
  });
}

/** Draws a typed edge. Idempotent. Missing pages exit 1 — reported, not thrown. */
function addLink(fromSlug, toSlug, linkType) {
  return enqueue(async () => {
    const result = await runGBrain(['link', fromSlug, toSlug, '--link-type', linkType]);
    if (result.off) {
      return { ok: false, off: true };
    }
    if (result.code !== 0) {
      return { ok: false, reason: result.stderr.trim().slice(0, 200) };
    }
    return { ok: true };
  });
}

/** FTS search. Parses `[score] slug -- snippet` lines. Empty when brain off. */
function searchBrain(query) {
  return enqueue(async () => {
    const result = await runGBrain(['search', query]);
    if (result.off || result.code !== 0) {
      return [];
    }
    const hits = [];
    for (const line of result.stdout.split('\n')) {
      const match = line.match(/^\[([\d.]+)\]\s+(\S+)\s+--\s+(.*)$/);
      if (match) {
        hits.push({ score: Number(match[1]), slug: match[2], snippet: match[3] });
      }
    }
    return hits;
  });
}

/** Pages of one type, from `list --type` TSV. Empty when brain off. */
function listPagesByType(pageType) {
  return enqueue(async () => {
    const result = await runGBrain(['list', '--type', pageType]);
    if (result.off || result.code !== 0) {
      return [];
    }
    return result.stdout
      .split('\n')
      .map((line) => line.split('\t'))
      .filter((columns) => columns.length >= 2 && columns[0].includes('/'))
      .map(([slug, type, date, title]) => ({ slug, type, date, title: title ?? '' }));
  });
}

/**
 * Mirrors the synced catalog into the brain: one `catalog-tool` page per
 * active tool, plus explicit recommends_for edges (frontmatter_links don't
 * materialize — Phase 0). Links to targets that don't exist yet (a skill the
 * learner hasn't started) are skipped quietly and re-tried on the next sync.
 */
async function upsertCatalogIntoBrain(catalog) {
  if (!catalog || !Array.isArray(catalog.tools) || catalog.tools.length === 0) {
    return { upserted: 0 };
  }
  let upserted = 0;
  for (const tool of catalog.tools) {
    const putResult = await putPage(
      `catalog/${tool.id}`,
      'catalog-tool',
      {
        tool_id: tool.id,
        display_name: tool.displayName,
        url: tool.url,
        category: tool.category ?? '',
        trigger_keywords: tool.triggerKeywords ?? [],
        why: tool.whyWePickThis ?? '',
        recommends_for: tool.recommendsFor ?? [],
        status: 'active',
      },
      tool.knowledgeBrief ?? '',
    );
    if (putResult.off) {
      return { upserted, off: true };
    }
    if (putResult.ok) {
      upserted += 1;
      for (const target of tool.recommendsFor ?? []) {
        await addLink(`catalog/${tool.id}`, String(target), 'recommends_for');
      }
    }
  }
  for (const retiredId of catalog.retired ?? []) {
    await putPage(
      `catalog/${retiredId}`,
      'catalog-tool',
      { tool_id: retiredId, status: 'retired' },
      'Retired from the central catalog. Page kept for history.',
    );
  }
  status.catalogPagesUpserted = upserted;
  return { upserted };
}

module.exports = {
  initializeBrain,
  getStatus,
  putPage,
  addLink,
  searchBrain,
  listPagesByType,
  upsertCatalogIntoBrain,
};
