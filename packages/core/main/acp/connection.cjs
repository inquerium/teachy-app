// JSON-RPC 2.0 over an ACP adapter's stdio, newline-delimited.
//
// Transport only — it knows nothing about sessions or prompts.
//
// Traffic is bidirectional in a way plain request/response plumbing isn't: the
// agent sends notifications (streaming text) *and* requests we must answer
// (permission prompts). An unanswered request hangs the turn forever, so
// `onRequest` is effectively mandatory, not optional.

const { spawn } = require('node:child_process');
const { spawnArgsFor } = require('./locator.cjs');

class AcpConnection {
  /**
   * @param {string} executablePath
   * @param {{cwd: string, env: NodeJS.ProcessEnv, adapterArgs?: string[]}} options
   */
  constructor(executablePath, { cwd, env, adapterArgs = [] }) {
    // Custom harnesses often need arguments — an internal tool is commonly
    // `company-cli acp` or `node /opt/agent/index.js --acp` rather than a
    // dedicated binary.
    const { command, args, options } = spawnArgsFor(executablePath, adapterArgs);

    this.child = spawn(command, args, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      ...options,
    });

    this.buffer = '';
    this.nextRequestId = 1;
    this.pending = new Map();
    this.finished = false;
    /** Kept so a crash is reported with the adapter's last words, not a bare code. */
    this.stderrTail = [];

    this.onNotification = null;
    this.onRequest = null;

    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk) => this.#ingest(chunk));

    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (chunk) => {
      this.stderrTail.push(chunk);
      if (this.stderrTail.length > 20) this.stderrTail.shift();
    });

    this.child.on('error', (error) => this.#finish(`adapter failed to start: ${error.message}`));
    this.child.on('exit', (code, signal) =>
      this.#finish(`adapter exited (code ${code}${signal ? `, signal ${signal}` : ''})`),
    );
  }

  get isRunning() {
    return !this.finished && this.child.exitCode === null && !this.child.killed;
  }

  #ingest(chunk) {
    this.buffer += chunk;
    let newlineIndex;
    while ((newlineIndex = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, newlineIndex).trim();
      this.buffer = this.buffer.slice(newlineIndex + 1);
      if (line) this.#handleLine(line);
    }
  }

  #handleLine(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      // Adapters occasionally print non-JSON diagnostics to stdout. Skipping is
      // correct — treating it as fatal would kill working sessions.
      return;
    }

    // Agent → client request: has a method AND an id, and we owe a reply.
    if (message.method && message.id !== undefined && message.id !== null) {
      this.onRequest?.(message.id, message.method, message.params ?? {});
      return;
    }

    // Notification: method, no id.
    if (message.method) {
      this.onNotification?.(message);
      return;
    }

    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    clearTimeout(pending.timer);

    if (message.error) {
      const error = new Error(message.error.message ?? 'unknown agent error');
      error.code = message.error.code ?? -1;
      error.isAgentError = true;
      pending.reject(error);
      return;
    }
    pending.resolve(message.result ?? {});
  }

  /** Fails every in-flight request exactly once. */
  #finish(reason) {
    if (this.finished) return;
    this.finished = true;
    const detail = this.stderrTail.join('').trim().slice(-400);
    const orphaned = [...this.pending.values()];
    this.pending.clear();
    for (const { reject, timer } of orphaned) {
      clearTimeout(timer);
      const error = new Error(detail ? `${reason} — ${detail}` : reason);
      error.isConnectionClosed = true;
      reject(error);
    }
  }

  /**
   * Sends a request and awaits its response. The default timeout is generous
   * because `session/prompt` covers a whole model turn.
   */
  send(method, params, timeoutMs = 180_000) {
    if (!this.isRunning) {
      const error = new Error('adapter is no longer running');
      error.isConnectionClosed = true;
      return Promise.reject(error);
    }

    const id = this.nextRequestId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`timed out waiting for ${method}`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });

      try {
        this.#write({ jsonrpc: '2.0', id, method, params });
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  respond(id, result) {
    try {
      this.#write({ jsonrpc: '2.0', id, result });
    } catch {
      /* the agent is gone; nothing useful left to do */
    }
  }

  respondError(id, code, message) {
    try {
      this.#write({ jsonrpc: '2.0', id, error: { code, message } });
    } catch {
      /* as above */
    }
  }

  notify(method, params) {
    try {
      this.#write({ jsonrpc: '2.0', method, params });
    } catch {
      /* as above */
    }
  }

  #write(payload) {
    if (!this.isRunning) {
      const error = new Error('adapter is no longer running');
      error.isConnectionClosed = true;
      throw error;
    }
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  terminate() {
    if (this.child.exitCode === null && !this.child.killed) {
      this.child.kill();
    }
    this.#finish('connection closed by Teachy');
  }
}

module.exports = { AcpConnection };
