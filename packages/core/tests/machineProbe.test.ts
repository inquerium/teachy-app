import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/**
 * The allow-list probe against fixture directories. The test that matters
 * most is adversarial: an app that is NOT allow-listed must leave zero trace
 * in anything the probe persists — that is decision 0008's whole point.
 */

function freshProbe() {
  for (const modulePath of ['../main/machineProbe.cjs', '../main/catalogSync.cjs', '../main/telemetry.cjs']) {
    delete require.cache[require.resolve(modulePath)];
  }
  return require('../main/machineProbe.cjs');
}

let teachyHome: string;
let fixtureRoot: string;

function makeApp(name: string, version?: string) {
  const contents = path.join(fixtureRoot, 'Applications', name, 'Contents');
  fs.mkdirSync(contents, { recursive: true });
  if (version) {
    fs.writeFileSync(
      path.join(contents, 'Info.plist'),
      `<?xml version="1.0"?><plist><dict><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>`,
    );
  }
}

function makeCli(name: string) {
  const binDir = path.join(fixtureRoot, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(path.join(binDir, name), '#!/bin/sh\n');
  fs.chmodSync(path.join(binDir, name), 0o755);
}

const CATALOG_TOOLS = [
  {
    id: 'cursor',
    displayName: 'Cursor',
    detectApps: ['Cursor.app'],
    detectClis: ['cursor'],
  },
  {
    id: 'vercel',
    displayName: 'Vercel',
    detectApps: [],
    detectClis: ['vercel'],
  },
];

beforeEach(() => {
  teachyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'teachy-probe-home-'));
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'teachy-probe-fixture-'));
  process.env.TEACHY_HOME = teachyHome;
});

afterEach(() => {
  delete process.env.TEACHY_HOME;
  fs.rmSync(teachyHome, { recursive: true, force: true });
  fs.rmSync(fixtureRoot, { recursive: true, force: true });
});

describe('machineProbe', () => {
  it('detects allow-listed apps (with version) and CLIs, and persists them', () => {
    const probe = freshProbe();
    makeApp('Cursor.app', '0.99.1');
    makeCli('vercel');
    makeCli('git');

    const result = probe.probeMachine({
      catalogTools: CATALOG_TOOLS,
      applicationsDir: path.join(fixtureRoot, 'Applications'),
      pathDirs: [path.join(fixtureRoot, 'bin')],
    });
    const { inventory, flips } = probe.diffAndPersistInventory(result);

    const ids = result.found.map((finding: { id: string }) => finding.id).sort();
    expect(ids).toEqual(['cli:git', 'cursor', 'vercel']);
    expect(result.found.find((f: { id: string }) => f.id === 'cursor')?.version).toBe('0.99.1');
    expect(flips).toHaveLength(3);
    expect(inventory.tools.cursor.status).toBe('installed');
    // Hardware summary exists and carries no hostname.
    expect(inventory.machine.platform).toBeTruthy();
    expect(JSON.stringify(inventory.machine)).not.toContain(os.hostname());
  });

  it('flips status to absent on uninstall — history kept, never deleted', () => {
    const probe = freshProbe();
    makeCli('vercel');
    const withTool = probe.probeMachine({
      catalogTools: CATALOG_TOOLS,
      applicationsDir: path.join(fixtureRoot, 'Applications'),
      pathDirs: [path.join(fixtureRoot, 'bin')],
    });
    probe.diffAndPersistInventory(withTool, '2026-07-01T00:00:00Z');

    fs.rmSync(path.join(fixtureRoot, 'bin', 'vercel'));
    const withoutTool = probe.probeMachine({
      catalogTools: CATALOG_TOOLS,
      applicationsDir: path.join(fixtureRoot, 'Applications'),
      pathDirs: [path.join(fixtureRoot, 'bin')],
    });
    const { inventory, flips } = probe.diffAndPersistInventory(withoutTool, '2026-07-02T00:00:00Z');

    expect(flips).toContainEqual({ id: 'vercel', to: 'absent' });
    expect(inventory.tools.vercel.status).toBe('absent');
    expect(inventory.tools.vercel.firstSeenAt).toBe('2026-07-01T00:00:00Z');
  });

  it('ADVERSARIAL: a decoy app not on the allow-list leaves zero trace anywhere under ~/.teachy', () => {
    const probe = freshProbe();
    const decoyName = 'SecretTherapyJournal';
    makeApp(`${decoyName}.app`, '1.0');
    makeApp('Cursor.app', '1.2.3');
    makeCli('some-private-tool');

    const result = probe.probeMachine({
      catalogTools: CATALOG_TOOLS,
      applicationsDir: path.join(fixtureRoot, 'Applications'),
      pathDirs: [path.join(fixtureRoot, 'bin')],
    });
    probe.diffAndPersistInventory(result);

    // The probe result itself never carried the decoy…
    expect(JSON.stringify(result)).not.toContain(decoyName);
    expect(JSON.stringify(result)).not.toContain('some-private-tool');

    // …and neither does ANY byte persisted under the Teachy home.
    const persistedFiles: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(fullPath);
        else persistedFiles.push(fullPath);
      }
    };
    walk(teachyHome);
    expect(persistedFiles.length).toBeGreaterThan(0);
    for (const filePath of persistedFiles) {
      const contents = fs.readFileSync(filePath, 'utf8');
      expect(contents).not.toContain(decoyName);
      expect(contents).not.toContain('some-private-tool');
    }
  });

  it('getMachineInventory serves the persisted state for the renderer', () => {
    const probe = freshProbe();
    makeCli('git');
    probe.diffAndPersistInventory(
      probe.probeMachine({
        catalogTools: [],
        applicationsDir: path.join(fixtureRoot, 'Applications'),
        pathDirs: [path.join(fixtureRoot, 'bin')],
      }),
    );
    const inventory = probe.getMachineInventory();
    expect(inventory.tools.map((tool: { id: string }) => tool.id)).toContain('cli:git');
    expect(inventory.probedAt).toBeTruthy();
  });
});
