import { fileURLToPath } from 'node:url';
import path from 'node:path';
import react from '@vitejs/plugin-react';

const CORE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Builds the Vite config for one Teachy edition.
 *
 * Every edition renders the *same* app from `@teachy/core` — the only difference
 * is where `@teachy/edition` resolves. That single alias is the whole seam: core
 * imports edition content and feature flags through it, so a new edition is a
 * config entry plus a module, not a fork.
 *
 * @param {object} options
 * @param {string} options.editionPath Absolute path to the edition module.
 * @param {string} options.appRoot     Absolute path to the app package (build output goes here).
 * @param {number} [options.port]      Dev server port; must differ per edition so both can run at once.
 */
export function defineTeachyConfig({ editionPath, appRoot, port = 5183 }) {
  return {
    plugins: [react()],
    // The HTML entry and all renderer source live in core; the app supplies only
    // its edition. Vite is rooted at core so relative asset paths keep working.
    root: CORE_ROOT,
    base: './',
    resolve: {
      alias: {
        '@teachy/edition': editionPath,
        // Lets edition modules import contract types by package path rather than
        // brittle ../../.. chains.
        '@teachy/core': CORE_ROOT,
      },
    },
    build: {
      outDir: path.join(appRoot, 'dist'),
      emptyOutDir: true,
    },
    server: {
      port,
      strictPort: true,
      fs: {
        // The closed-source B2B edition lives in a different checkout to core, so
        // every import crosses a tree boundary that Vite blocks by default. Both
        // roots have to be allowed explicitly or nothing outside the app loads —
        // and the B2C edition never hits this, because it sits inside teachy-app.
        allow: [CORE_ROOT, appRoot],
      },
    },
    test: {
      // Every edition runs core's whole suite plus its own, so a shared change is
      // proven against each product before it ships.
      //
      // Globbed from the package roots rather than `src/` — core keeps some suites
      // outside src (tests/telemetry.test.ts), and scoping to src silently dropped
      // it from every edition run while core-standalone still passed.
      include: [
        path.join(CORE_ROOT, '**/*.test.ts?(x)'),
        path.join(appRoot, '**/*.test.ts?(x)'),
      ],
      exclude: ['**/node_modules/**', '**/dist/**', '**/dist-installers/**'],
    },
  };
}

export { CORE_ROOT };
