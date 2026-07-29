import { defineConfig } from 'vite';
import path from 'node:path';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore -- plain .mjs helper shared by every edition
import { defineTeachyConfig } from '@teachy/core/vite';

/**
 * The entire build difference between editions is which module `@teachy/edition`
 * resolves to. Everything else — renderer, main process, capabilities — is core.
 */
export default defineConfig(
  defineTeachyConfig({
    editionPath: path.resolve(__dirname, 'edition/index.ts'),
    appRoot: __dirname,
    port: 5183,
  }),
);
