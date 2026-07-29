// Edition identity for the main process.
//
// The renderer gets its edition through a Vite alias, but the main process is
// plain CommonJS loaded by Electron before any bundler runs — so the app passes
// its edition in as JSON on the environment and core reads it here.
//
// Everything has a fallback, because core has to stay runnable on its own for
// engine work that doesn't care which product it is.

const path = require('node:path');

function readEdition() {
  const raw = process.env.TEACHY_EDITION;
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (error) {
    console.error('[edition] TEACHY_EDITION is not valid JSON, falling back to core defaults:', error.message);
    return null;
  }
}

const parsed = readEdition();

const edition = {
  id: parsed?.id ?? 'core',
  productName: parsed?.productName ?? 'Teachy',
  // Distinct per edition so B2C and B2B can be installed side by side without
  // fighting over config, the single-instance lock, or installer identity.
  appId: parsed?.appId ?? 'ai.teachy.core',
  /**
   * Where the built renderer lives. Each edition builds to its own app package,
   * so this is not core's own dist once an edition is driving.
   */
  rendererDistDir: parsed?.rendererDistDir ?? path.join(__dirname, '..', 'dist'),
  features: parsed?.features ?? {
    allowPersonalAcpRuntimes: true,
    allowCustomAcpHarnesses: true,
    allowOpenRouterKey: true,
  },
};

/** Absolute path to the renderer entry HTML. */
function rendererEntryFile() {
  return path.join(edition.rendererDistDir, 'index.html');
}

module.exports = { edition, rendererEntryFile };
