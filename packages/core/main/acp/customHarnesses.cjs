// Bring-your-own ACP agent.
//
// Two audiences, one mechanism:
//
//   • A company with an internal coding agent — plenty of them wrap a model
//     behind their own CLI for policy, logging, or a private endpoint. If it
//     speaks ACP over stdio, Teachy can tutor through it, and no learner data
//     leaves whatever perimeter that tool already enforces.
//   • Anyone using an adapter Teachy has never heard of. The ACP adapter
//     ecosystem moves faster than Teachy releases do, so hardcoding the list
//     would make every new agent wait for a build.
//
// A harness names an executable Teachy will spawn. That is a real capability, so
// it is deliberately file-based in a directory the learner owns rather than
// anything a web page or course JSON could reach — nothing here is remotely
// configurable, and a harness is only ever read from local disk.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function harnessDirectory() {
  const base =
    process.platform === 'win32'
      ? process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming')
      : path.join(os.homedir(), 'Library', 'Application Support');
  return path.join(base, 'Teachy', 'ACPHarnesses');
}

const TEMPLATE = {
  id: 'my-internal-agent',
  label: 'Internal Agent',
  subscription: 'your company account',
  command: 'my-agent-acp',
  args: [],
  env: {},
  install_hint: 'Ask your platform team for the ACP adapter command.',
  docs_url: '',
  restrictive_mode: null,
  auth_probe: null,
};

/**
 * Validates one parsed harness object.
 *
 * Pure so it can be tested without touching disk. Returns `{runtime}` or
 * `{error}` — a bad harness is reported, never silently skipped, because a typo
 * in a hand-written JSON file is the single most likely thing to go wrong here
 * and a silent skip looks identical to "Teachy ignored my tool".
 *
 * @param {unknown} raw
 * @param {string} sourceName
 */
function normalizeHarness(raw, sourceName = 'harness.json') {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: `${sourceName}: expected a JSON object.` };
  }
  const source = /** @type {Record<string, unknown>} */ (raw);

  const id = typeof source.id === 'string' ? source.id.trim() : '';
  const command = typeof source.command === 'string' ? source.command.trim() : '';

  if (!id) return { error: `${sourceName}: missing "id".` };
  if (!command) return { error: `${sourceName}: missing "command".` };
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(id)) {
    return { error: `${sourceName}: "id" must be a simple name (letters, digits, . _ -).` };
  }
  if (id === 'claude' || id === 'codex') {
    return { error: `${sourceName}: "${id}" is a built-in runtime id — pick another.` };
  }

  const args = Array.isArray(source.args)
    ? source.args.filter((arg) => typeof arg === 'string')
    : [];

  // An internal tool often needs an endpoint or a profile name. Values are
  // stringified and never logged.
  const env = {};
  if (source.env && typeof source.env === 'object' && !Array.isArray(source.env)) {
    for (const [key, value] of Object.entries(source.env)) {
      if (typeof key === 'string' && (typeof value === 'string' || typeof value === 'number')) {
        env[key] = String(value);
      }
    }
  }

  const authProbe =
    source.auth_probe && typeof source.auth_probe === 'object'
      ? source.auth_probe
      : // No probe means Teachy can't tell signed-in from signed-out, so it
        // reports "ready" once the command exists and lets the first real turn
        // surface any auth error. Better than inventing a check that lies.
        null;

  return {
    runtime: {
      id,
      label: typeof source.label === 'string' && source.label.trim() ? source.label.trim() : id,
      subscriptionName:
        typeof source.subscription === 'string' && source.subscription.trim()
          ? source.subscription.trim()
          : 'your own account',
      adapterCommand: command,
      adapterArgs: args,
      adapterEnv: env,
      // A custom harness is spawned directly; there is no npm package to install
      // and no separate vendor CLI to distinguish from it.
      adapterPackage: '',
      vendorCommand: command,
      vendorInstall: typeof source.install_hint === 'string' ? source.install_hint : '',
      loginCommand: typeof source.login_command === 'string' ? source.login_command : '',
      authProbe,
      restrictiveMode:
        typeof source.restrictive_mode === 'string' ? source.restrictive_mode : null,
      docsURL: typeof source.docs_url === 'string' ? source.docs_url : '',
      isCustom: true,
    },
  };
}

/**
 * Reads every harness JSON in the directory.
 * @returns {{runtimes: object[], errors: string[]}}
 */
function loadCustomRuntimes(directory = harnessDirectory()) {
  let entries;
  try {
    entries = fs.readdirSync(directory);
  } catch {
    return { runtimes: [], errors: [] };
  }

  const runtimes = [];
  const errors = [];
  const seenIds = new Set();

  for (const entry of entries.filter((name) => name.toLowerCase().endsWith('.json')).sort()) {
    const fullPath = path.join(directory, entry);
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
    } catch (error) {
      errors.push(`${entry}: not valid JSON (${error.message}).`);
      continue;
    }

    const result = normalizeHarness(parsed, entry);
    if (result.error) {
      errors.push(result.error);
      continue;
    }
    if (seenIds.has(result.runtime.id)) {
      errors.push(`${entry}: duplicate id "${result.runtime.id}" — skipped.`);
      continue;
    }
    seenIds.add(result.runtime.id);
    runtimes.push(result.runtime);
  }

  return { runtimes, errors };
}

/** Creates the folder and a commented starter file if it isn't there yet. */
function ensureHarnessDirectory() {
  const directory = harnessDirectory();
  fs.mkdirSync(directory, { recursive: true });
  const templatePath = path.join(directory, 'EXAMPLE-my-internal-agent.json.txt');
  if (!fs.existsSync(templatePath)) {
    // .txt so it isn't loaded as a real harness — it's documentation, and a
    // half-filled template silently failing to load is a bad first experience.
    fs.writeFileSync(
      templatePath,
      `Rename to my-internal-agent.json and edit.\n\n${JSON.stringify(TEMPLATE, null, 2)}\n`,
      'utf8',
    );
  }
  return directory;
}

module.exports = {
  harnessDirectory,
  ensureHarnessDirectory,
  loadCustomRuntimes,
  normalizeHarness,
  TEMPLATE,
};
