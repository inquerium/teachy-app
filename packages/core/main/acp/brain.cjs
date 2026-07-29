// Teachy's tutor brain, borrowed from a subscription the learner already pays for.
//
// One long-lived adapter process, one fresh ACP session per request. The process
// is expensive to start (node boot plus vendor CLI init) and cheap to keep;
// sessions are the opposite. Per-request sessions also preserve the semantics the
// renderer already assumes — it sends the whole conversation on every call, so a
// reused stateful session would count the history twice.
//
// What this deliberately does NOT do: let the agent act. These adapters front
// real coding agents with file and shell tools, and Teachy shows rather than does
// (decision 0014). Four independent constraints, all on by default:
//
//   1. initialize advertises no filesystem and no terminal capability
//   2. the session is pinned to the runtime's most restrictive mode
//   3. every session/request_permission is answered reject_always
//   4. cwd is an empty scratch directory
//
// `allowTools` relaxes all four and is off unless the learner opts in.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { AcpConnection } = require('./connection.cjs');
const { runtimeById } = require('./runtimes.cjs');
const locator = require('./locator.cjs');

/** Empty workspace handed to the adapter, so a stray file read finds nothing. */
function scratchWorkspace() {
  const base =
    process.platform === 'win32'
      ? process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local')
      : path.join(os.homedir(), 'Library', 'Application Support');
  const directory = path.join(base, 'Teachy', 'ACPScratch');
  fs.mkdirSync(directory, { recursive: true });
  return directory;
}

class AcpBrain {
  constructor() {
    this.connection = null;
    this.connectedRuntimeId = null;
    this.promptCapabilities = {};
    /** sessionId → (event) => void */
    this.sinks = new Map();
    this.allowTools = false;
  }

  get supportsImages() {
    return this.promptCapabilities.image === true;
  }

  setAllowTools(allowTools) {
    if (this.allowTools === allowTools) return;
    this.allowTools = allowTools;
    // Capabilities are negotiated at initialize, so this needs a fresh process.
    this.teardown();
  }

  // ------------------------------------------------------------------ turn

  /**
   * Runs one stateless turn.
   *
   * @param {object} params
   * @param {string} params.runtimeId
   * @param {Array<object>} params.promptBlocks ACP content blocks, already built.
   * @param {(text: string) => void} [params.onChunk] Receives each text delta.
   * @returns {Promise<string>} the full answer
   */
  async prompt({ runtimeId, promptBlocks, onChunk }) {
    try {
      return await this.#runTurn({ runtimeId, promptBlocks, onChunk });
    } catch (error) {
      // A dead adapter is the common failure — the vendor CLI updated itself, or
      // the machine slept. One clean respawn, then give up.
      if (!error?.isConnectionClosed) throw error;
      this.teardown();
      return this.#runTurn({ runtimeId, promptBlocks, onChunk });
    }
  }

  async #runTurn({ runtimeId, promptBlocks, onChunk }) {
    const runtime = runtimeById(runtimeId);
    const connection = await this.#ensureConnection(runtime);

    const sessionResult = await connection.send(
      'session/new',
      { cwd: scratchWorkspace(), mcpServers: [] },
      60_000,
    );
    const sessionId = sessionResult.sessionId;
    if (!sessionId) throw new Error('session/new returned no sessionId');

    await this.#applyRestrictiveMode(connection, runtime, sessionId, sessionResult);

    let answer = '';
    this.sinks.set(sessionId, (event) => {
      if (event.kind !== 'text') return;
      answer += event.text;
      onChunk?.(event.text);
    });

    try {
      const blocks = this.supportsImages
        ? promptBlocks
        : promptBlocks.filter((block) => block.type !== 'image');

      const result = await connection.send(
        'session/prompt',
        { sessionId, prompt: blocks },
        240_000,
      );
      const stopReason = result.stopReason ?? 'end_turn';

      if (!answer) {
        if (stopReason === 'refusal') {
          throw new Error(`${runtime.label} declined to answer.`);
        }
        throw new Error(`Agent returned no text (stopReason: ${stopReason}).`);
      }
      return answer;
    } catch (error) {
      throw this.#mapAuthError(error, runtime);
    } finally {
      this.sinks.delete(sessionId);
      connection.notify('session/close', { sessionId });
    }
  }

  /**
   * The adapters report a missing subscription session as a JSON-RPC error at
   * prompt time, not at initialize — verified as -32000 "Authentication required"
   * against claude-agent-acp 0.63.0. Tagging it here is what lets the settings UI
   * offer a Sign In button instead of showing a raw protocol error.
   */
  #mapAuthError(error, runtime) {
    if (!error?.isAgentError) return error;
    const message = String(error.message ?? '').toLowerCase();
    const looksLikeAuth =
      message.includes('authentication required') ||
      message.includes('not logged in') ||
      message.includes('unauthorized') ||
      message.includes('please log in') ||
      message.includes('sign in');
    if (!looksLikeAuth) return error;

    const authError = new Error(`Not signed in to ${runtime.label}. Sign in and try again.`);
    authError.isAuthRequired = true;
    return authError;
  }

  async #applyRestrictiveMode(connection, runtime, sessionId, sessionResult) {
    if (this.allowTools || !runtime.restrictiveMode) return;

    // Only set a mode the agent advertises; an unknown id errors on some adapters.
    const modes = sessionResult.modes ?? {};
    const available = (modes.availableModes ?? []).map((mode) => mode.id);
    if (!available.includes(runtime.restrictiveMode)) return;
    if (modes.currentModeId === runtime.restrictiveMode) return;

    try {
      await connection.send(
        'session/set_mode',
        { sessionId, modeId: runtime.restrictiveMode },
        20_000,
      );
    } catch {
      // Non-fatal: permission rejection and the empty cwd still hold the line.
    }
  }

  // ------------------------------------------------------------ connection

  async #ensureConnection(runtime) {
    if (this.connection?.isRunning && this.connectedRuntimeId === runtime.id) {
      return this.connection;
    }
    this.teardown();

    const adapterPath = locator.locate(runtime.adapterCommand);
    if (!adapterPath) {
      // Distinguish the two "not installed" states — they have different fixes.
      const error = locator.locate(runtime.vendorCommand)
        ? new Error(`${runtime.label}'s ACP adapter (${runtime.adapterCommand}) isn't installed.`)
        : new Error(`The ${runtime.label} CLI (${runtime.vendorCommand}) isn't installed.`);
      error.isSetupRequired = true;
      throw error;
    }

    const connection = new AcpConnection(adapterPath, {
      cwd: scratchWorkspace(),
      // A custom harness may need its own endpoint or profile in the environment.
      env: { ...locator.adapterEnvironment(), ...(runtime.adapterEnv ?? {}) },
      adapterArgs: runtime.adapterArgs ?? [],
    });

    connection.onNotification = (message) => {
      if (message.method !== 'session/update') return;
      const { sessionId, update } = message.params ?? {};
      const text = update?.content?.text;
      if (!sessionId || typeof text !== 'string') return;

      const sink = this.sinks.get(sessionId);
      if (!sink) return;
      if (update.sessionUpdate === 'agent_message_chunk') {
        sink({ kind: 'text', text });
      } else if (update.sessionUpdate === 'agent_thought_chunk') {
        // Reasoning must never reach the answer.
        sink({ kind: 'thought', text });
      }
    };

    connection.onRequest = (id, method, params) => {
      this.#answerAgentRequest(connection, id, method, params);
    };

    const initializeResult = await connection.send(
      'initialize',
      {
        protocolVersion: 1,
        clientCapabilities: {
          // Advertising no filesystem is the load-bearing half of the sandbox: a
          // well-behaved agent won't even try once we say we can't.
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: { name: 'Teachy', version: process.env.npm_package_version ?? '0.1.0' },
      },
      60_000,
    );

    this.promptCapabilities = initializeResult.agentCapabilities?.promptCapabilities ?? {};
    this.connection = connection;
    this.connectedRuntimeId = runtime.id;

    const agentName = initializeResult.agentInfo?.name ?? runtime.adapterCommand;
    console.log(`[acp] connected to ${agentName}, images=${this.supportsImages}`);
    return connection;
  }

  /** Every branch must reply — an unanswered request hangs the turn forever. */
  #answerAgentRequest(connection, id, method, params) {
    if (method === 'session/request_permission') {
      const options = params.options ?? [];
      const wantedKinds = this.allowTools
        ? ['allow_always', 'allow_once']
        : ['reject_always', 'reject_once'];

      const chosen = wantedKinds
        .map((kind) => options.find((option) => option.kind === kind))
        .find(Boolean);

      if (!chosen?.optionId) {
        connection.respond(id, { outcome: { outcome: 'cancelled' } });
        return;
      }
      connection.respond(id, { outcome: { outcome: 'selected', optionId: chosen.optionId } });
      return;
    }

    if (method === 'fs/read_text_file' || method === 'fs/write_text_file') {
      // We advertised fs: false. Anything asking anyway gets a refusal, not a hang.
      connection.respondError(id, -32601, 'Teachy does not grant filesystem access to the tutor.');
      return;
    }

    connection.respondError(id, -32601, 'Method not supported by Teachy.');
  }

  teardown() {
    this.connection?.terminate();
    this.connection = null;
    this.connectedRuntimeId = null;
    this.promptCapabilities = {};
    this.sinks.clear();
  }
}

// ---------------------------------------------------------------- status

function runCommand(executablePath, args, timeoutMs = 12_000) {
  const { command, args: spawnArgs, options } = locator.spawnArgsFor(executablePath, args);
  return new Promise((resolve) => {
    execFile(
      command,
      spawnArgs,
      {
        timeout: timeoutMs,
        env: locator.adapterEnvironment(),
        windowsHide: true,
        ...options,
      },
      (error, stdout, stderr) => {
        resolve({ ok: !error, stdout: stdout ?? '', stderr: stderr ?? '' });
      },
    );
  });
}

/**
 * Four-state status. Each state has a different one-tap fix, so collapsing them
 * into "unavailable" would leave the learner guessing which one they're in.
 * @returns {Promise<{runtimeId: string, availability: string, adapterPath: string|null, vendorPath: string|null}>}
 */
async function probeRuntime(runtimeId) {
  const runtime = runtimeById(runtimeId);
  const adapterPath = locator.locate(runtime.adapterCommand);
  const vendorPath = locator.locate(runtime.vendorCommand);

  if (!vendorPath) {
    return { runtimeId: runtime.id, availability: 'vendor-missing', adapterPath, vendorPath: null };
  }
  if (!adapterPath) {
    return { runtimeId: runtime.id, availability: 'adapter-missing', adapterPath: null, vendorPath };
  }

  const probe = runtime.authProbe;
  if (!probe) {
    // A custom harness with no declared probe: the command exists, so treat it as
    // usable and let the first real turn surface any auth problem. Inventing a
    // check here would only produce a confident wrong answer.
    return { runtimeId: runtime.id, availability: 'ready', adapterPath, vendorPath };
  }

  const { ok, stdout, stderr } = await runCommand(vendorPath, probe.args);

  let loggedIn = false;
  if (probe.kind === 'json-bool') {
    // Deliberately not branching on exit status — see runtimes.cjs.
    try {
      loggedIn = JSON.parse(stdout.trim())[probe.key] === true;
    } catch {
      loggedIn = false;
    }
  } else {
    loggedIn = ok && !`${stdout}${stderr}`.toLowerCase().includes(probe.loggedOutMarker);
  }

  return {
    runtimeId: runtime.id,
    availability: loggedIn ? 'ready' : 'logged-out',
    adapterPath,
    vendorPath,
  };
}

module.exports = { AcpBrain, probeRuntime, scratchWorkspace };
