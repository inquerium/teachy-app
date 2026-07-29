const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveTeachyHomeDirectory } = require('./telemetry.cjs');
const { getToolCatalog } = require('./catalogSync.cjs');

/**
 * Allow-list-only machine probe (decision 0008 pattern: privacy at the sink,
 * enforced HERE at the host, not requested of callers).
 *
 * What it may look for is the union of:
 *   - detection rules carried by the synced tool catalog (detect_apps,
 *     detect_bundle_ids, detect_clis on each catalog page), and
 *   - the small curated dev-tool CLI list below.
 *
 * The full /Applications listing exists only as a local variable inside one
 * function call — nothing outside the allow-list is ever returned, persisted,
 * mirrored to the brain, or logged. Uninstalls are status FLIPS with history
 * kept (`status: absent`), never deletions. Hardware comes from the Node `os`
 * module only, and deliberately excludes the hostname.
 *
 * Everything is injectable (application dir, PATH dirs, clock) so vitest can
 * probe fixture directories on any platform.
 */

/**
 * Curated dev-tool CLIs Teachy may recognize even without a catalog entry —
 * generic environment facts a coach legitimately uses ("you already have
 * git"). Extend deliberately; every addition widens what the probe may see.
 */
const CURATED_CLI_ALLOWLIST = ['git', 'node', 'npm', 'bun', 'python3', 'docker', 'brew', 'gh', 'code'];

function inventoryFilePath() {
  return path.join(resolveTeachyHomeDirectory(), 'inventory.json');
}

function saveJsonAtomic(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.tmp`;
  fs.writeFileSync(temporaryPath, JSON.stringify(value, null, 2));
  fs.renameSync(temporaryPath, filePath);
}

function loadInventory() {
  try {
    if (fs.existsSync(inventoryFilePath())) {
      return JSON.parse(fs.readFileSync(inventoryFilePath(), 'utf8'));
    }
  } catch (loadError) {
    console.error('[probe] unreadable inventory, starting fresh:', loadError.message);
  }
  return { probedAt: null, machine: null, tools: {} };
}

/** Best-effort version from an XML Info.plist. Binary plists yield null. */
function readAppVersion(appDirectory) {
  try {
    const plistPath = path.join(appDirectory, 'Contents', 'Info.plist');
    const plistText = fs.readFileSync(plistPath, 'utf8');
    const match = plistText.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

function isExecutableFile(filePath) {
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/** Hardware summary — Node os module only, no hostname (it can name a person). */
function readHardwareSummary() {
  return {
    platform: os.platform(),
    arch: os.arch(),
    osRelease: os.release(),
    cpuModel: os.cpus()[0]?.model ?? 'unknown',
    cpuCount: os.cpus().length,
    memoryGb: Math.round(os.totalmem() / 1024 ** 3),
  };
}

/**
 * One probe pass. Returns ONLY allow-listed findings.
 *
 * @param {object} [options]
 * @param {Array}  [options.catalogTools]     parsed catalog (detection rules)
 * @param {string} [options.applicationsDir]  default /Applications
 * @param {string[]} [options.pathDirs]       default PATH entries
 */
function probeMachine(options = {}) {
  const catalogTools = options.catalogTools ?? getToolCatalog().tools;
  const applicationsDir = options.applicationsDir ?? '/Applications';
  const pathDirs = options.pathDirs ?? String(process.env.PATH ?? '').split(path.delimiter).filter(Boolean);

  // Allow-list construction — the ONLY names the rest of this function may emit.
  const appNameToCatalogId = new Map();
  const cliNameToCatalogId = new Map();
  for (const tool of catalogTools) {
    for (const appName of tool.detectApps ?? []) {
      appNameToCatalogId.set(String(appName), tool.id);
    }
    for (const cliName of tool.detectClis ?? []) {
      cliNameToCatalogId.set(String(cliName), tool.id);
    }
  }
  for (const cliName of CURATED_CLI_ALLOWLIST) {
    if (!cliNameToCatalogId.has(cliName)) {
      cliNameToCatalogId.set(cliName, null);
    }
  }

  const found = [];

  // Applications: the directory listing stays inside this block.
  try {
    for (const entryName of fs.readdirSync(applicationsDir)) {
      const catalogId = appNameToCatalogId.get(entryName);
      if (catalogId === undefined) {
        continue; // not allow-listed — never leaves this loop
      }
      found.push({
        id: catalogId ?? `app:${entryName.replace(/\.app$/, '').toLowerCase()}`,
        kind: 'app',
        name: entryName.replace(/\.app$/, ''),
        catalogId,
        version: readAppVersion(path.join(applicationsDir, entryName)),
      });
    }
  } catch {
    // No such directory (non-mac, tests without fixtures) — apps just absent.
  }

  // CLIs: pure fs PATH scan, no shelling out.
  for (const [cliName, catalogId] of cliNameToCatalogId) {
    const isPresent = pathDirs.some((directory) => isExecutableFile(path.join(directory, cliName)));
    if (isPresent) {
      found.push({
        id: catalogId ?? `cli:${cliName}`,
        kind: 'cli',
        name: cliName,
        catalogId,
        version: null,
      });
    }
  }

  return { machine: readHardwareSummary(), found };
}

/**
 * Diffs a probe pass against the persisted inventory and applies status
 * flips. Returns { inventory, flips } where flips lists what changed —
 * the brain mirror writes exactly those.
 */
function diffAndPersistInventory(probeResult, nowIso = new Date().toISOString()) {
  const inventory = loadInventory();
  inventory.machine = probeResult.machine;
  inventory.probedAt = nowIso;
  inventory.tools = inventory.tools ?? {};

  const flips = [];
  const presentIds = new Set();

  for (const finding of probeResult.found) {
    presentIds.add(finding.id);
    const known = inventory.tools[finding.id];
    if (!known) {
      inventory.tools[finding.id] = {
        status: 'installed',
        kind: finding.kind,
        name: finding.name,
        catalogId: finding.catalogId,
        version: finding.version,
        firstSeenAt: nowIso,
        lastSeenAt: nowIso,
      };
      flips.push({ id: finding.id, to: 'installed' });
    } else {
      if (known.status !== 'installed') {
        known.status = 'installed';
        flips.push({ id: finding.id, to: 'installed' });
      }
      known.lastSeenAt = nowIso;
      known.version = finding.version ?? known.version;
    }
  }

  // Tombstone: previously seen, now gone. History (firstSeenAt etc.) stays.
  for (const [toolId, known] of Object.entries(inventory.tools)) {
    if (!presentIds.has(toolId) && known.status === 'installed') {
      known.status = 'absent';
      flips.push({ id: toolId, to: 'absent' });
    }
  }

  saveJsonAtomic(inventoryFilePath(), inventory);
  return { inventory, flips };
}

/** The renderer's read path — served from disk, no probe triggered. */
function getMachineInventory() {
  const inventory = loadInventory();
  return {
    probedAt: inventory.probedAt,
    machine: inventory.machine,
    tools: Object.entries(inventory.tools ?? {}).map(([id, record]) => ({ id, ...record })),
  };
}

const PROBE_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** Probe + persist + mirror to the brain, at most once per cadence. */
async function probeIfStale(brainService, options = {}) {
  const intervalMs = options.intervalMs ?? PROBE_INTERVAL_MS;
  const inventory = loadInventory();
  if (inventory.probedAt && Date.now() - Date.parse(inventory.probedAt) < intervalMs) {
    return { skipped: 'fresh', probedAt: inventory.probedAt };
  }
  return runProbe(brainService, options);
}

/** One full probe: scan, diff, persist, mirror flips into the brain. */
async function runProbe(brainService, options = {}) {
  const probeResult = probeMachine(options);
  const { inventory, flips } = diffAndPersistInventory(probeResult);

  if (brainService) {
    await mirrorInventoryToBrain(brainService, inventory, flips);
  }
  return { probedAt: inventory.probedAt, toolCount: probeResult.found.length, flips };
}

/**
 * Brain mirror: one machine page, one tools/<id> page per status flip, and
 * the explicit edges (installed_on, instance_of — frontmatter_links do not
 * materialize, Phase 0). Brain off → brainService returns defined "off"
 * results and this is a no-op that retries next probe.
 */
async function mirrorInventoryToBrain(brainService, inventory, flips) {
  const machinePut = await brainService.putPage(
    'machine/this-machine',
    'machine',
    { ...inventory.machine },
    'This machine, as the allow-list probe sees it. Hardware via the Node os module only.',
  );
  if (machinePut.off) {
    return;
  }

  for (const flip of flips) {
    const record = inventory.tools[flip.id];
    if (!record) continue;
    const slug = `tools/${flip.id.replace(/[^a-z0-9-]/gi, '-').toLowerCase()}`;
    await brainService.putPage(
      slug,
      'tool',
      {
        tool_id: flip.id,
        display_name: record.name,
        kind: record.kind,
        status: record.status,
        version: record.version ?? '',
        first_seen: record.firstSeenAt,
        last_seen: record.lastSeenAt,
      },
      record.status === 'installed'
        ? `${record.name} is installed on this machine.`
        : `${record.name} was installed on this machine and is now absent. History kept.`,
    );
    await brainService.addLink(slug, 'machine/this-machine', 'installed_on');
    if (record.catalogId) {
      await brainService.addLink(slug, `catalog/${record.catalogId}`, 'instance_of');
    }
  }
}

module.exports = {
  probeMachine,
  diffAndPersistInventory,
  getMachineInventory,
  probeIfStale,
  runProbe,
  inventoryFilePath,
  CURATED_CLI_ALLOWLIST,
  PROBE_INTERVAL_MS,
};
