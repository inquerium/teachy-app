// Electron entry for the B2C edition.
//
// Deliberately thin. It declares who this build is, then hands control to the
// shared engine — the same engine the B2B build starts the same way, with a
// different manifest. Anything that grows here is a sign something edition-
// specific leaked into startup and probably belongs behind a feature flag in
// edition/index.ts instead.

const path = require('node:path');

process.env.TEACHY_EDITION = JSON.stringify({
  id: 'b2c',
  productName: 'Teachy',
  appId: 'ai.teachy.b2c',
  // Each edition builds its renderer into its own package.
  rendererDistDir: path.join(__dirname, 'dist'),
  features: {
    allowPersonalAcpRuntimes: true,
    allowCustomAcpHarnesses: true,
    allowOpenRouterKey: true,
  },
});

require('@teachy/core/main');
