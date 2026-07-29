#!/usr/bin/env node
/**
 * Launch Electron for one edition.
 *
 * Runs from the *app* package (b2c, b2b, …) rather than core, so Electron reads
 * that edition's package.json `main` and starts its thin entry — which is what
 * sets TEACHY_EDITION before handing over to the shared engine.
 *
 * ELECTRON_RUN_AS_NODE is stripped deliberately: Cursor and some agent shells set
 * it, which makes require('electron') return a path string instead of the API, and
 * the main process then crashes on ipcMain.
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const coreRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// npm sets this to the workspace package that invoked the script; falling back to
// cwd keeps `node packages/core/scripts/startElectron.mjs` working from anywhere.
const appRoot = process.env.TEACHY_APP_ROOT ?? process.env.npm_config_local_prefix ?? process.cwd();
const launchRoot = appRoot === path.resolve(appRoot) ? appRoot : coreRoot;

const electronBinary = require('electron');

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electronBinary, ['.'], {
  cwd: launchRoot,
  env,
  stdio: 'inherit',
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
