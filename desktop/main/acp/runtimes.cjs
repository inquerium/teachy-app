// Catalog of ACP backends Teachy can borrow a brain from.
//
// The point: a learner already paying for Claude Pro or ChatGPT Plus shouldn't
// also have to fund OpenRouter credits. Both vendors ship a CLI that holds a
// logged-in subscription session, and both have an Agent Client Protocol adapter
// that exposes that session over stdio JSON-RPC.
//
// Every field that differs by OS is a function of `process.platform`, because the
// install story is genuinely different on each and a Windows learner following a
// `curl | bash` hint is stuck.

const IS_WINDOWS = process.platform === 'win32';

/**
 * @typedef {object} AcpRuntime
 * @property {string} id
 * @property {string} label            Shown in the picker.
 * @property {string} subscriptionName What the learner is actually paying for.
 * @property {string} adapterCommand   Executable that speaks ACP on stdio.
 * @property {string} adapterPackage   npm package providing adapterCommand.
 * @property {string} vendorCommand    CLI that owns the login session.
 * @property {string} vendorInstall    Platform-correct install command line.
 * @property {string} loginCommand     Interactive login command line.
 * @property {object} authProbe        How to ask whether a session exists.
 * @property {string|null} restrictiveMode Most locked-down session mode offered.
 * @property {string} docsURL
 */

/** @type {AcpRuntime[]} */
const RUNTIMES = [
  {
    id: 'claude',
    label: 'Claude',
    subscriptionName: 'Claude Pro or Max',
    adapterCommand: 'claude-agent-acp',
    adapterPackage: '@agentclientprotocol/claude-agent-acp',
    vendorCommand: 'claude',
    vendorInstall: IS_WINDOWS
      ? 'irm https://claude.ai/install.ps1 | iex'
      : 'curl -fsSL https://claude.ai/install.sh | bash',
    loginCommand: 'claude auth login',
    // `claude auth status` exits 0 whether or not a session exists — verified
    // against Claude Code 2.1.211. Branching on the exit code reports every
    // logged-out user as signed in, so read the JSON body instead.
    authProbe: { kind: 'json-bool', args: ['auth', 'status'], key: 'loggedIn' },
    // Adapter offers auto / default / acceptEdits / plan / dontAsk. "plan" sounds
    // safer but changes the answer shape — it returns plans instead of tutoring.
    restrictiveMode: 'default',
    docsURL: 'https://code.claude.com/docs/en/getting-started',
  },
  {
    id: 'codex',
    label: 'Codex',
    subscriptionName: 'ChatGPT Plus, Pro, or Business',
    adapterCommand: 'codex-acp',
    adapterPackage: '@zed-industries/codex-acp',
    vendorCommand: 'codex',
    vendorInstall: IS_WINDOWS ? 'npm install -g @openai/codex' : 'brew install codex',
    loginCommand: 'codex login',
    authProbe: { kind: 'stdout-marker', args: ['login', 'status'], loggedOutMarker: 'not logged in' },
    restrictiveMode: 'read-only',
    docsURL: 'https://developers.openai.com/codex/cli',
  },
];

const { loadCustomRuntimes } = require('./customHarnesses.cjs');

/**
 * Built-ins plus whatever harnesses the learner (or their platform team) dropped
 * in. Read fresh each call so adding an internal tool doesn't need a restart.
 */
function allRuntimes() {
  return [...RUNTIMES, ...loadCustomRuntimes().runtimes];
}

function runtimeById(runtimeId) {
  return allRuntimes().find((runtime) => runtime.id === runtimeId) ?? RUNTIMES[0];
}

module.exports = { RUNTIMES, allRuntimes, runtimeById, IS_WINDOWS };
