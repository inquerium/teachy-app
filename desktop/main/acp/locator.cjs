// Finds CLI tools from inside a packaged Electron app, on both platforms.
//
// This module exists because of one failure that looks like "the feature is
// broken" but is really "we can't see the binary":
//
//   • macOS — an .app launched from Finder inherits
//     PATH=/usr/bin:/bin:/usr/sbin:/sbin. The Claude CLI installs to
//     ~/.local/bin and Homebrew's node to /opt/homebrew/bin. Neither is visible,
//     so a naive lookup reports "not installed" to someone who has it working in
//     their terminal. Fix: ask the real login shell for its PATH.
//
//   • Windows — there is no login shell to ask, and npm's global bin
//     (%APPDATA%\npm) is usually already on PATH, so `where.exe` plus a handful
//     of known install directories does the job.
//
// The second Windows-only trap is that npm global "binaries" are .cmd shims.
// spawn() cannot execute those directly; see `spawnArgsFor`.

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const IS_WINDOWS = process.platform === 'win32';

/** Extensions Windows will treat as executable, in the order we prefer them. */
const WINDOWS_EXECUTABLE_EXTENSIONS = ['.cmd', '.exe', '.bat', '.ps1', ''];

let cachedSearchPath = null;
const cachedLocations = new Map();

function homeDir() {
  return os.homedir();
}

/** Directories checked directly, on top of whatever PATH reports. */
function fallbackDirectories() {
  const home = homeDir();
  if (IS_WINDOWS) {
    const appData = process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming');
    const localAppData = process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
    return [
      path.join(appData, 'npm'), // npm -g
      path.join(home, '.local', 'bin'), // claude install.ps1
      path.join(localAppData, 'Programs', 'nodejs'),
      path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'nodejs'),
      path.join(home, '.bun', 'bin'),
      path.join(home, '.cargo', 'bin'),
    ];
  }
  return [
    path.join(home, '.local', 'bin'), // claude install.sh
    '/opt/homebrew/bin', // Apple silicon Homebrew
    '/usr/local/bin', // Intel Homebrew, node
    path.join(home, '.bun', 'bin'),
    path.join(home, '.volta', 'bin'),
    path.join(home, '.npm-global', 'bin'),
    path.join(home, '.cargo', 'bin'),
    '/usr/bin',
    '/bin',
  ];
}

/** ~/.nvm/versions/node/<version>/bin — one level deeper than everything else. */
function nvmDirectories() {
  const root = path.join(homeDir(), '.nvm', 'versions', 'node');
  try {
    return fs.readdirSync(root).map((version) => path.join(root, version, 'bin'));
  } catch {
    return [];
  }
}

/**
 * The learner's real PATH.
 *
 * On macOS/Linux this shells out to their login shell with `-ilc` so both
 * .zprofile (Homebrew's shellenv) and .zshrc (where people add ~/.local/bin) are
 * sourced. The sentinel markers are not decoration — interactive rc files print
 * banners and version-manager noise, and the markers are the only reliable way to
 * pick our line out of it.
 */
function searchPath() {
  if (cachedSearchPath) return cachedSearchPath;

  let discovered = process.env.PATH ?? '';

  if (!IS_WINDOWS) {
    const shell = process.env.SHELL || '/bin/zsh';
    const begin = '__TEACHY_PATH_BEGIN__';
    const end = '__TEACHY_PATH_END__';
    try {
      const output = execFileSync(shell, ['-ilc', `printf '%s%s%s' '${begin}' "$PATH" '${end}'`], {
        encoding: 'utf8',
        timeout: 8000,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const start = output.indexOf(begin);
      const stop = output.indexOf(end, start);
      if (start >= 0 && stop > start) {
        discovered = output.slice(start + begin.length, stop) || discovered;
      }
    } catch {
      // A broken rc file or a shell that hangs — fall through to process PATH
      // plus the fallback directories, which covers the standard installs.
    }
  }

  const directories = discovered.split(path.delimiter).filter(Boolean);
  for (const candidate of [...fallbackDirectories(), ...nvmDirectories()]) {
    if (!directories.includes(candidate)) directories.push(candidate);
  }

  cachedSearchPath = directories.join(path.delimiter);
  return cachedSearchPath;
}

function isExecutable(candidate) {
  try {
    const stat = fs.statSync(candidate);
    if (!stat.isFile()) return false;
    if (IS_WINDOWS) return true; // no execute bit to check
    fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Absolute path to `command`, or null.
 *
 * A `TEACHY_ACP_PATH_<COMMAND>` environment variable wins over discovery — the
 * escape hatch for a non-standard install, and how the tests point at a mock.
 */
function locate(command) {
  const overrideKey = `TEACHY_ACP_PATH_${command.toUpperCase().replace(/-/g, '_')}`;
  const override = process.env[overrideKey];
  if (override && isExecutable(override)) return override;

  // A custom harness may name an absolute path rather than something on PATH —
  // an internal tool often lives at /opt/company/bin/agent or C:\Tools\agent.exe.
  if (path.isAbsolute(command) || command.includes(path.sep)) {
    return isExecutable(command) ? command : null;
  }

  if (cachedLocations.has(command)) return cachedLocations.get(command);

  let resolved = null;
  const extensions = IS_WINDOWS ? WINDOWS_EXECUTABLE_EXTENSIONS : [''];

  outer: for (const directory of searchPath().split(path.delimiter)) {
    if (!directory) continue;
    for (const extension of extensions) {
      const candidate = path.join(directory, command + extension);
      if (isExecutable(candidate)) {
        resolved = candidate;
        break outer;
      }
    }
  }

  cachedLocations.set(command, resolved);
  return resolved;
}

/**
 * Turns a resolved path into arguments spawn() can actually run.
 *
 * npm installs global CLIs on Windows as .cmd shims, and child_process cannot
 * execute a .cmd directly — it needs the command processor. Passing
 * `shell: true` instead would re-parse the whole command line and break on the
 * spaces in "C:\Users\First Last\AppData\...", so route through cmd.exe with
 * verbatim arguments the way cross-spawn does.
 *
 * `platform` and `comSpec` are parameters rather than reads of `process` so the
 * Windows branch is testable from a Mac — otherwise the one piece of logic that
 * only ever runs on Windows would be the one piece nobody can run.
 */
function buildSpawnArgs(executablePath, args = [], platform = process.platform, comSpec = process.env.ComSpec) {
  const isBatch = platform === 'win32' && /\.(cmd|bat)$/i.test(executablePath);
  if (!isBatch) {
    return { command: executablePath, args, options: {} };
  }
  return {
    command: comSpec || 'cmd.exe',
    args: ['/d', '/s', '/c', `"${executablePath}"`, ...args],
    options: { windowsVerbatimArguments: true },
  };
}

function spawnArgsFor(executablePath, args = []) {
  return buildSpawnArgs(executablePath, args);
}

/** Environment for a spawned adapter — it shells out to node and the vendor CLI. */
function adapterEnvironment() {
  return {
    ...process.env,
    PATH: searchPath(),
    Path: searchPath(), // Windows env keys are case-insensitive but Node's object isn't
    CLAUDE_CODE_ENTRYPOINT: 'teachy-acp',
    NO_COLOR: '1',
  };
}

/** Drops caches so a freshly-installed binary is visible without a restart. */
function invalidateCaches() {
  cachedSearchPath = null;
  cachedLocations.clear();
}

module.exports = {
  locate,
  searchPath,
  spawnArgsFor,
  buildSpawnArgs,
  adapterEnvironment,
  invalidateCaches,
  isExecutable,
  IS_WINDOWS,
};
