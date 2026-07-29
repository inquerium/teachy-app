const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { resolveTeachyHomeDirectory } = require('./telemetry.cjs');

/**
 * Port of LearnerBrainProvisioner.swift for the Electron main process — the
 * seam that turns the consumer brain from inert to live. Same posture: if no
 * gbrain runtime is discoverable, resolve to null and the app behaves exactly
 * as it does today. Provisioning must never block or crash startup.
 *
 * Differences from the Swift original, all from the Phase 0 spike
 * (docs/design/2026-07-29-consumer-brain.md):
 *  - Home is relocated via GBRAIN_HOME (verified at v0.42.67.0). GBRAIN_HOME
 *    is a PARENT directory — gbrain appends `.gbrain` itself — so the store
 *    lands at ~/.teachy/brain/.gbrain/, dodging the ~/.gbrain company-brain
 *    collision (decision 0009) with zero fork patches.
 *  - After init, config.json's `schema_pack` is pointed at teachy-learner-v1.
 *    (init defaults it to gbrain-base-v2; the Swift provisioner misses this —
 *    flagged in the needs-your-Mac checklist.)
 */

/** Parent directory handed to GBRAIN_HOME. The store is `<this>/.gbrain/`. */
function brainHomeDirectory() {
  return path.join(resolveTeachyHomeDirectory(), 'brain');
}

function brainStoreDirectory() {
  return path.join(brainHomeDirectory(), '.gbrain');
}

function brainDatabasePath() {
  return path.join(brainStoreDirectory(), 'brain.pglite');
}

function brainConfigPath() {
  return path.join(brainStoreDirectory(), 'config.json');
}

const SCHEMA_PACK_NAME = 'teachy-learner-v1';

function schemaPackInstallPath() {
  return path.join(brainStoreDirectory(), 'schema-packs', SCHEMA_PACK_NAME, 'pack.yaml');
}

function isExecutable(filePath) {
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function fileExists(filePath) {
  try {
    return fs.existsSync(filePath);
  } catch {
    return false;
  }
}

/**
 * Resolution order (first hit wins), mirroring the Swift provisioner with the
 * bundled paths adjusted for electron-builder extraResources:
 *   1. Env overrides — TEACHY_GBRAIN_BINARY (direct), or the pair
 *      TEACHY_GBRAIN_BUN + TEACHY_GBRAIN_CLI (bun runtime).
 *   2. Bundled — <resources>/gbrain-runtime/{bun, gbrain/src/cli.ts}
 *      (see build.extraResources + scripts/build-gbrain-bundle.sh).
 *   3. `gbrain` on PATH.
 *   4. A user-installed binary at ~/.teachy/bin/gbrain.
 * Returns { binaryPath, prefixArguments } or null (brain stays off).
 */
function resolveExecutable() {
  const env = process.env;

  if (env.TEACHY_GBRAIN_BINARY && isExecutable(env.TEACHY_GBRAIN_BINARY)) {
    return { binaryPath: env.TEACHY_GBRAIN_BINARY, prefixArguments: [] };
  }
  if (
    env.TEACHY_GBRAIN_BUN &&
    env.TEACHY_GBRAIN_CLI &&
    isExecutable(env.TEACHY_GBRAIN_BUN) &&
    fileExists(env.TEACHY_GBRAIN_CLI)
  ) {
    return { binaryPath: env.TEACHY_GBRAIN_BUN, prefixArguments: ['run', env.TEACHY_GBRAIN_CLI] };
  }

  if (process.resourcesPath) {
    const bundledBun = path.join(process.resourcesPath, 'gbrain-runtime', 'bun');
    const bundledCli = path.join(process.resourcesPath, 'gbrain-runtime', 'gbrain', 'src', 'cli.ts');
    if (isExecutable(bundledBun) && fileExists(bundledCli)) {
      return { binaryPath: bundledBun, prefixArguments: ['run', bundledCli] };
    }
  }

  for (const pathEntry of String(env.PATH ?? '').split(path.delimiter)) {
    if (!pathEntry) continue;
    const candidate = path.join(pathEntry, 'gbrain');
    if (isExecutable(candidate)) {
      return { binaryPath: candidate, prefixArguments: [] };
    }
  }

  const userBinary = path.join(resolveTeachyHomeDirectory(), 'bin', 'gbrain');
  if (isExecutable(userBinary)) {
    return { binaryPath: userBinary, prefixArguments: [] };
  }

  return null;
}

/**
 * The schema pack travels with the app: packaged builds carry it as an
 * extraResource; dev builds read it straight from learner-brain/ in the repo.
 */
function resolvePackSource() {
  const candidates = [];
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'gbrain-runtime', 'teachy-learner-v1.yaml'));
  }
  candidates.push(path.join(__dirname, '..', '..', 'learner-brain', 'teachy-learner-v1.yaml'));
  return candidates.find((candidate) => fileExists(candidate)) ?? null;
}

function runProcess(executable, args, options = {}) {
  return new Promise((resolve) => {
    const child = spawn(executable, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', (spawnError) => resolve({ code: -1, stdout, stderr: String(spawnError.message) }));
    child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
    if (options.stdin != null) {
      child.stdin.write(options.stdin);
    }
    child.stdin.end();
  });
}

/**
 * One-time, best-effort provisioning. Returns a launch descriptor
 * { binaryPath, prefixArguments, brainHome } or null. Never throws.
 */
async function provisionBrain() {
  try {
    const executable = resolveExecutable();
    if (!executable) {
      console.log('[brain] no gbrain runtime found — consumer brain stays disabled');
      return null;
    }

    const brainHome = brainHomeDirectory();
    fs.mkdirSync(brainHome, { recursive: true });
    const spawnEnv = { ...process.env, GBRAIN_HOME: brainHome };

    // Idempotent pack install — write only when absent or stale, so a pack
    // upgrade shipped with the app lands on next launch.
    const packSource = resolvePackSource();
    if (packSource) {
      const installed = fileExists(schemaPackInstallPath())
        ? fs.readFileSync(schemaPackInstallPath(), 'utf8')
        : null;
      const source = fs.readFileSync(packSource, 'utf8');
      if (installed !== source) {
        fs.mkdirSync(path.dirname(schemaPackInstallPath()), { recursive: true });
        fs.writeFileSync(schemaPackInstallPath(), source);
        console.log(`[brain] installed schema pack ${SCHEMA_PACK_NAME}`);
      }
    } else {
      console.error('[brain] schema pack source not found — pages would be untyped, staying disabled');
      return null;
    }

    // First run only: the PGLite directory is the "already initialized" signal.
    if (!fileExists(brainDatabasePath())) {
      console.log('[brain] initializing PGLite brain (first run, ~10s one-time)');
      const initResult = await runProcess(
        executable.binaryPath,
        [...executable.prefixArguments, 'init', '--pglite', '--no-embedding'],
        { cwd: brainHome, env: spawnEnv },
      );
      if (initResult.code !== 0 || !fileExists(brainDatabasePath())) {
        console.error('[brain] init failed — staying disabled:', initResult.stderr.slice(0, 300));
        return null;
      }
    }

    // Point the brain at our pack. init defaults schema_pack to gbrain-base-v2.
    try {
      const config = JSON.parse(fs.readFileSync(brainConfigPath(), 'utf8'));
      if (config.schema_pack !== SCHEMA_PACK_NAME) {
        config.schema_pack = SCHEMA_PACK_NAME;
        fs.writeFileSync(brainConfigPath(), `${JSON.stringify(config, null, 2)}\n`);
        console.log(`[brain] config.json schema_pack → ${SCHEMA_PACK_NAME}`);
      }
    } catch (configError) {
      console.error('[brain] could not set schema_pack — staying disabled:', configError.message);
      return null;
    }

    console.log(`[brain] live — runtime ${executable.binaryPath}, store ${brainStoreDirectory()}`);
    return { ...executable, brainHome };
  } catch (provisionError) {
    console.error('[brain] provisioning failed — staying disabled:', provisionError.message);
    return null;
  }
}

module.exports = {
  provisionBrain,
  resolveExecutable,
  brainHomeDirectory,
  brainStoreDirectory,
  brainDatabasePath,
  runProcess,
  SCHEMA_PACK_NAME,
};
