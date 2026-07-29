// The Windows spawn path is the one piece of ACP plumbing that only ever runs on
// Windows, which makes it the piece most likely to ship broken. `buildSpawnArgs`
// takes the platform as an argument precisely so it can be checked from any
// machine — these assertions are the Windows coverage.
import { describe, expect, it } from 'vitest';
// eslint-disable-next-line @typescript-eslint/no-var-requires
import { buildSpawnArgs } from '../../main/acp/locator.cjs';

const WINDOWS_CMD = 'C:\\Users\\First Last\\AppData\\Roaming\\npm\\claude-agent-acp.cmd';
const UNIX_BIN = '/opt/homebrew/bin/claude-agent-acp';

describe('buildSpawnArgs', () => {
  it('runs a unix binary directly', () => {
    expect(buildSpawnArgs(UNIX_BIN, [], 'darwin')).toEqual({
      command: UNIX_BIN,
      args: [],
      options: {},
    });
  });

  it('routes a Windows .cmd shim through the command processor', () => {
    // spawn() cannot execute a .cmd directly — it fails with EINVAL/ENOENT.
    const result = buildSpawnArgs(WINDOWS_CMD, [], 'win32', 'C:\\Windows\\System32\\cmd.exe');
    expect(result.command).toBe('C:\\Windows\\System32\\cmd.exe');
    expect(result.args.slice(0, 3)).toEqual(['/d', '/s', '/c']);
    expect(result.options).toEqual({ windowsVerbatimArguments: true });
  });

  it('quotes the path so spaces in the profile name survive', () => {
    // "C:\Users\First Last\..." is the common case that breaks naive shell:true.
    const result = buildSpawnArgs(WINDOWS_CMD, [], 'win32');
    expect(result.args[3]).toBe(`"${WINDOWS_CMD}"`);
  });

  it('keeps caller arguments after the quoted path', () => {
    const result = buildSpawnArgs(WINDOWS_CMD, ['install', '-g', 'pkg'], 'win32');
    expect(result.args.slice(4)).toEqual(['install', '-g', 'pkg']);
  });

  it('falls back to cmd.exe when ComSpec is unset', () => {
    expect(buildSpawnArgs(WINDOWS_CMD, [], 'win32', undefined).command).toBe('cmd.exe');
  });

  it('leaves a Windows .exe alone — only batch shims need the wrapper', () => {
    const exePath = 'C:\\Program Files\\nodejs\\node.exe';
    expect(buildSpawnArgs(exePath, [], 'win32')).toEqual({
      command: exePath,
      args: [],
      options: {},
    });
  });

  it('does not wrap a .cmd when running on macOS', () => {
    expect(buildSpawnArgs('/tmp/weird.cmd', [], 'darwin').command).toBe('/tmp/weird.cmd');
  });
});
