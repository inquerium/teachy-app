#!/usr/bin/env node
/**
 * Build helper for the tool catalog — the node half of publish-tool.sh.
 *
 *   node scripts/toolCatalogBuild.cjs validate <page.md> [...more]
 *   node scripts/toolCatalogBuild.cjs index <toolsDir>            # index.json to stdout
 *   node scripts/toolCatalogBuild.cjs registry <toolsDir> <out>   # regenerate bundled stackRegistry.json
 *
 * Uses the SAME parser the app syncs with (desktop/main/toolPageFormat.cjs),
 * so a page that publishes is by construction a page every consumer can read.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  parseToolPage,
  validateToolPage,
  toStackRegistryEntry,
} = require('../desktop/main/toolPageFormat.cjs');

function listToolPages(toolsDir) {
  return fs
    .readdirSync(toolsDir)
    .filter((name) => name.endsWith('.md'))
    .sort()
    .map((name) => path.join(toolsDir, name));
}

function readValidatedPage(filePath) {
  const expectedToolId = path.basename(filePath, '.md');
  const raw = fs.readFileSync(filePath, 'utf8');
  const page = parseToolPage(raw);
  const problems = validateToolPage(page, expectedToolId);
  if (problems.length > 0) {
    throw new Error(`${filePath}:\n  - ${problems.join('\n  - ')}`);
  }
  return { page, raw };
}

const [, , command, ...args] = process.argv;

try {
  if (command === 'validate') {
    if (args.length === 0) throw new Error('validate needs at least one page path');
    for (const filePath of args) {
      readValidatedPage(filePath);
      console.log(`ok ${filePath}`);
    }
  } else if (command === 'index') {
    const [toolsDir] = args;
    const tools = listToolPages(toolsDir).map((filePath) => {
      const { raw } = readValidatedPage(filePath);
      return {
        id: path.basename(filePath, '.md'),
        file: `tools/${path.basename(filePath)}`,
        sha256: crypto.createHash('sha256').update(raw).digest('hex'),
      };
    });
    process.stdout.write(`${JSON.stringify({ generatedAt: new Date().toISOString(), tools }, null, 2)}\n`);
  } else if (command === 'registry') {
    const [toolsDir, outPath] = args;
    if (!toolsDir || !outPath) throw new Error('registry needs <toolsDir> <outPath>');
    const entries = listToolPages(toolsDir).map((filePath) => toStackRegistryEntry(readValidatedPage(filePath).page));
    fs.writeFileSync(outPath, `${JSON.stringify(entries, null, 2)}\n`);
    console.log(`wrote ${entries.length} tools to ${outPath}`);
  } else {
    throw new Error(`unknown command "${command}" — use validate | index | registry`);
  }
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
