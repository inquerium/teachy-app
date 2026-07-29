import { describe, expect, it } from 'vitest';
import { availableAppIds, resolveLaunch } from '../../main/openApp.cjs';

/**
 * `open-url` on both platforms carries the comment "this must never become a way
 * to launch programs". `open-app` deliberately *is* one, so the registry is the
 * only thing standing between a model's output and a spawned process. These are
 * the refusals.
 */
describe('resolveLaunch', () => {
  it('opens a known app by bundle id on macOS', () => {
    expect(resolveLaunch('chrome', 'darwin')).toEqual({
      command: 'open',
      args: ['-b', 'com.google.Chrome'],
    });
  });

  it('opens a known app through cmd on Windows', () => {
    const resolved = resolveLaunch('chrome', 'win32');
    expect('args' in resolved && resolved.args.slice(0, 2)).toEqual(['/c', 'start']);
    // The empty title argument is required or cmd treats the app name as the
    // window title and opens a blank console instead.
    expect('args' in resolved && resolved.args[2]).toBe('');
  });

  it.each([
    ['an unknown app', 'malware'],
    ['an absolute path', '/bin/sh'],
    ['a Windows path', 'C:\\Windows\\System32\\cmd.exe'],
    ['a shell command', 'rm -rf /'],
    ['an empty string', ''],
    ['a non-string', 42],
  ])('refuses %s', (_label, candidate) => {
    const resolved = resolveLaunch(candidate as string, 'darwin');
    expect('error' in resolved).toBe(true);
  });

  it('never falls back to treating the name as a command', () => {
    const resolved = resolveLaunch('curl', 'darwin');
    expect('command' in resolved).toBe(false);
  });

  it('is case- and whitespace-insensitive for real ids', () => {
    expect(resolveLaunch('  Chrome  ', 'darwin')).toEqual(resolveLaunch('chrome', 'darwin'));
  });

  it('reports a known app that this platform lacks, rather than guessing', () => {
    const resolved = resolveLaunch('safari', 'win32');
    expect('error' in resolved && resolved.error).toMatch(/not available on this platform/);
  });

  it('lists different app sets per platform', () => {
    expect(availableAppIds('darwin')).toContain('safari');
    expect(availableAppIds('win32')).not.toContain('safari');
    expect(availableAppIds('win32')).toContain('edge');
  });
});
