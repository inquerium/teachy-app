// Opening an application for the learner.
//
// `open-url` on both platforms carries a deliberate comment — "this must never
// become a way to launch programs" — and that boundary is right: a coaching tool
// that can start arbitrary executables on request is a remote-execution primitive
// wearing a teaching hat. So this is not a general launcher. It resolves a name
// from a curated registry and refuses everything else; a path or an executable
// name from the model is never run.
//
// Implemented in Electron main rather than split across macHost.cjs and the C#
// sidecar, because launching an app is something Electron does on both platforms.
// One implementation means Windows and macOS cannot drift — which is exactly how
// the two desktop trees ended up with incompatible course schemas.

const { spawn } = require('node:child_process');

/**
 * Apps Teachy is allowed to open, by stable id.
 *
 * macOS launches by bundle id (survives renames and localisation); Windows by the
 * shell command that resolves through App Paths or PATH.
 */
const KNOWN_APPS = {
  chrome: {
    label: 'Google Chrome',
    darwin: { bundleId: 'com.google.Chrome' },
    win32: { command: 'chrome' },
  },
  edge: {
    label: 'Microsoft Edge',
    darwin: { bundleId: 'com.microsoft.edgemac' },
    win32: { command: 'msedge' },
  },
  safari: {
    label: 'Safari',
    darwin: { bundleId: 'com.apple.Safari' },
    win32: null,
  },
  firefox: {
    label: 'Firefox',
    darwin: { bundleId: 'org.mozilla.firefox' },
    win32: { command: 'firefox' },
  },
  vscode: {
    label: 'Visual Studio Code',
    darwin: { bundleId: 'com.microsoft.VSCode' },
    win32: { command: 'code' },
  },
  terminal: {
    label: 'Terminal',
    darwin: { bundleId: 'com.apple.Terminal' },
    win32: { command: 'wt' },
  },
  files: {
    label: 'Finder / File Explorer',
    darwin: { bundleId: 'com.apple.finder' },
    win32: { command: 'explorer' },
  },
  notes: {
    label: 'Notes / Notepad',
    darwin: { bundleId: 'com.apple.Notes' },
    win32: { command: 'notepad' },
  },
};

/** Ids this platform can actually open — used to tell the coach what exists. */
function availableAppIds(platform = process.platform) {
  return Object.entries(KNOWN_APPS)
    .filter(([, entry]) => entry[platform])
    .map(([id]) => id);
}

/**
 * Resolves an app id to a concrete launch instruction.
 *
 * Pure, and exported separately so the refusal rules are unit-tested rather than
 * trusted — this is the function standing between a model's output and a process
 * being started.
 *
 * @returns {{command: string, args: string[]} | {error: string}}
 */
function resolveLaunch(appId, platform = process.platform) {
  if (typeof appId !== 'string' || !appId.trim()) {
    return { error: 'No app was named.' };
  }
  const normalized = appId.trim().toLowerCase();

  const entry = KNOWN_APPS[normalized];
  if (!entry) {
    // Deliberately does not fall back to treating the string as a command.
    return {
      error:
        `Teachy will not open "${appId}" — only these are allowed: ` +
        `${availableAppIds(platform).join(', ')}.`,
    };
  }

  const platformEntry = entry[platform];
  if (!platformEntry) {
    return { error: `${entry.label} is not available on this platform.` };
  }

  if (platform === 'darwin') {
    // `-b` targets the bundle id, so a renamed or localised app still resolves.
    return { command: 'open', args: ['-b', platformEntry.bundleId] };
  }
  // `start` is a cmd builtin, hence the /c. The empty title argument is required:
  // without it cmd treats a quoted first argument as the window title and opens a
  // blank console instead of the app.
  return { command: process.env.ComSpec || 'cmd.exe', args: ['/c', 'start', '', platformEntry.command] };
}

/**
 * Opens an app for the learner. Resolves true, or throws with a message safe to
 * show — these strings reach the coach line, which is read aloud.
 */
async function openApp(appId, platform = process.platform) {
  const resolved = resolveLaunch(appId, platform);
  if ('error' in resolved) {
    throw new Error(resolved.error);
  }

  await new Promise((resolve, reject) => {
    const child = spawn(resolved.command, resolved.args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.on('error', (error) => reject(new Error(`Couldn't open that app: ${error.message}`)));
    child.on('spawn', () => {
      child.unref();
      resolve();
    });
  });

  return true;
}

module.exports = { KNOWN_APPS, availableAppIds, resolveLaunch, openApp };
