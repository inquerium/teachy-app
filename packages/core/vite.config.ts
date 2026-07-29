import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

/**
 * Core's own config, used when core is typechecked and tested in isolation.
 *
 * `@teachy/edition` resolves to the fixture here — core's suite covers the
 * engine, not anybody's curriculum. Real editions build through
 * `vite/defineTeachyConfig.mjs`, which points the same alias at their content.
 */
export default defineConfig({
  plugins: [react()],
  base: './',
  resolve: {
    alias: {
      '@teachy/edition': path.resolve(__dirname, 'src/edition/fixtureEdition.ts'),
      '@teachy/core': __dirname,
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
  server: {
    port: 5183,
    strictPort: true,
  },
});
