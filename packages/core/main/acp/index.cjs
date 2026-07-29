// IPC surface for the borrowed-subscription brain.
//
// The adapter is a child process, so all of this lives in the main process; the
// renderer only ever sees the enumerated channels registered here.
//
// Install and sign-in are split by risk. Installing the adapter is a normal
// `npm install -g`, done in-process with the log surfaced. Installing the vendor
// CLI is a remote install script and signing in needs a real TTY plus a browser
// handoff — both of those open a terminal with the command visible, so the
// learner sees it and owns what happens next.

const { execFile, spawn } = require('node:child_process');
const { shell } = require('electron');
const { AcpBrain, probeRuntime } = require('./brain.cjs');
const { allRuntimes, runtimeById } = require('./runtimes.cjs');
const { ensureHarnessDirectory, loadCustomRuntimes } = require('./customHarnesses.cjs');
const locator = require('./locator.cjs');
const { edition } = require('../edition.cjs');
const { permittedRuntimes, isRuntimePermitted } = require('./policy.cjs');

const brain = new AcpBrain();
let nextTurnId = 1;

function installAdapter(runtimeId) {
  const runtime = runtimeById(runtimeId);
  const npmPath = locator.locate('npm');
  if (!npmPath) {
    return Promise.resolve({
      ok: false,
      log: 'Node.js and npm are required to install the ACP adapter. Install Node 18+ first.',
    });
  }

  const { command, args, options } = locator.spawnArgsFor(npmPath, [
    'install',
    '-g',
    runtime.adapterPackage,
  ]);

  return new Promise((resolve) => {
    execFile(
      command,
      args,
      {
        timeout: 300_000,
        maxBuffer: 8 * 1024 * 1024,
        env: locator.adapterEnvironment(),
        windowsHide: true,
        ...options,
      },
      (error, stdout, stderr) => {
        // A freshly-installed binary lives in a directory we may have cached a miss for.
        locator.invalidateCaches();
        resolve({ ok: !error, log: `${stdout ?? ''}${stderr ?? ''}`.trim() });
      },
    );
  });
}

/** Opens the platform's terminal with a command visible but not yet run to completion. */
function openTerminalWith(commandLine) {
  if (!commandLine) return;
  if (process.platform === 'win32') {
    // `start` needs a window title argument before the program when quoting is involved.
    spawn(
      process.env.ComSpec || 'cmd.exe',
      ['/c', 'start', '"Teachy"', 'powershell', '-NoExit', '-Command', commandLine],
      { detached: true, stdio: 'ignore', windowsHide: false },
    ).unref();
    return;
  }
  const escaped = commandLine.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  spawn('osascript', ['-e', `tell application "Terminal" to activate`, '-e', `tell application "Terminal" to do script "${escaped}"`], {
    detached: true,
    stdio: 'ignore',
  }).unref();
}

/**
 * @param {import('electron').IpcMain} ipcMain
 * @param {() => import('electron').BrowserWindow[]} getWindows
 */
function registerAcpHandlers(ipcMain, getWindows) {
  ipcMain.handle('acp:list-runtimes', () => {
    const runtimes = permittedRuntimes(allRuntimes(), edition.features).map(
      ({ id, label, subscriptionName, adapterPackage, vendorCommand, isCustom }) => ({
        id,
        label,
        subscriptionName,
        adapterPackage,
        vendorCommand,
        isCustom: Boolean(isCustom),
      }),
    );
    // Harness problems travel with the list so a typo in a hand-written file
    // shows up in the UI instead of the tool just never appearing.
    return { runtimes, errors: loadCustomRuntimes().errors };
  });

  /** Creates the harness folder (with a starter template) and reveals it. */
  ipcMain.handle('acp:open-harness-folder', () => {
    const directory = ensureHarnessDirectory();
    void shell.openPath(directory);
    return directory;
  });

  ipcMain.handle('acp:probe', async (_event, runtimeId) => {
    try {
      return await probeRuntime(runtimeId);
    } catch (error) {
      return { runtimeId, availability: 'unknown', error: String(error?.message ?? error) };
    }
  });

  ipcMain.handle('acp:set-allow-tools', (_event, allowTools) => {
    brain.setAllowTools(Boolean(allowTools));
    return true;
  });

  ipcMain.handle('acp:install-adapter', (_event, runtimeId) => installAdapter(runtimeId));

  ipcMain.handle('acp:sign-in', (_event, runtimeId) => {
    openTerminalWith(runtimeById(runtimeId).loginCommand);
    return true;
  });

  ipcMain.handle('acp:install-vendor', (_event, runtimeId) => {
    openTerminalWith(runtimeById(runtimeId).vendorInstall);
    return true;
  });

  ipcMain.handle('acp:open-docs', (_event, runtimeId) => {
    const url = runtimeById(runtimeId).docsURL;
    if (url) shell.openExternal(url);
    return true;
  });

  ipcMain.handle('acp:teardown', () => {
    brain.teardown();
    return true;
  });

  /**
   * Runs one turn. Text arrives on the renderer as `acp:chunk` events tagged with
   * `turnId`, so several turns can be in flight without interleaving.
   *
   * The caller supplies the id. Generating it here looked fine and wasn't: the
   * handler's return value only arrives once the turn is *finished*, so a
   * renderer waiting to learn its own id has to accept every chunk in the
   * meantime — and the coach's reply and a verifier running concurrently would
   * bleed into each other.
   */
  ipcMain.handle('acp:prompt', async (event, { runtimeId, promptBlocks, turnId: callerTurnId }) => {
    const turnId = callerTurnId ?? `main-${nextTurnId++}`;
    const sender = event.sender;

    // Checked here rather than trusting the picker: the runtime id comes from
    // localStorage and outlives any UI that hid the option.
    if (!isRuntimePermitted(runtimeId, allRuntimes(), edition.features)) {
      return {
        ok: false,
        turnId,
        error: `${edition.productName} is not configured to use that AI runtime.`,
        isSetupRequired: true,
      };
    }

    try {
      const text = await brain.prompt({
        runtimeId,
        promptBlocks,
        onChunk: (chunk) => {
          if (!sender.isDestroyed()) sender.send('acp:chunk', { turnId, chunk });
        },
      });
      return { ok: true, turnId, text };
    } catch (error) {
      return {
        ok: false,
        turnId,
        error: String(error?.message ?? error),
        isAuthRequired: Boolean(error?.isAuthRequired),
        isSetupRequired: Boolean(error?.isSetupRequired),
      };
    }
  });

  // Never leave an orphaned node process behind.
  return () => {
    brain.teardown();
    void getWindows;
  };
}

module.exports = { registerAcpHandlers, brain };
