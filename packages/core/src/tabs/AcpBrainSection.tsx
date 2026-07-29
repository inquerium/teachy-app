// Settings card for borrowing a Claude Pro / ChatGPT subscription.
//
// The card is a state machine over one question — what is missing right now —
// because each of the four states has a different one-tap fix. Collapsing them
// into "unavailable" would leave the learner guessing whether to install a CLI,
// install an adapter, or just sign in.

import { useCallback, useEffect, useState } from 'react';
import {
  acpAllowsTools,
  acpRuntimeId,
  isAcpEnabled,
  setAcpAllowsTools,
  setAcpEnabled,
  setAcpRuntimeId,
  type AcpAvailability,
  type AcpRuntimeSummary,
} from '../state/acpClient';

const AVAILABILITY_COPY: Record<AcpAvailability, (runtime: AcpRuntimeSummary) => string> = {
  ready: (runtime) => `Signed in — Teachy is using your ${runtime.subscriptionName}`,
  'logged-out': (runtime) => `Installed, but not signed in to ${runtime.label} yet`,
  'adapter-missing': (runtime) => `${runtime.label} is installed — Teachy needs its ACP adapter too`,
  'vendor-missing': (runtime) => `${runtime.label} isn't installed on this computer`,
  unknown: (runtime) => `Couldn't check ${runtime.label}`,
};

export function AcpBrainSection() {
  const bridge = typeof window !== 'undefined' ? window.teachy?.acp : undefined;

  const [enabled, setEnabled] = useState(() => isAcpEnabled());
  const [runtimes, setRuntimes] = useState<AcpRuntimeSummary[]>([]);
  const [harnessErrors, setHarnessErrors] = useState<string[]>([]);
  const [runtimeId, setRuntimeId] = useState(() => acpRuntimeId());
  const [allowTools, setAllowTools] = useState(() => acpAllowsTools());
  const [availability, setAvailability] = useState<AcpAvailability | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; isError: boolean } | null>(null);

  const selectedRuntime = runtimes.find((runtime) => runtime.id === runtimeId) ?? runtimes[0];

  const reloadRuntimes = useCallback(async () => {
    if (!bridge) return;
    const listed = await bridge.listRuntimes();
    setRuntimes(listed.runtimes);
    setHarnessErrors(listed.errors);
  }, [bridge]);

  useEffect(() => {
    void reloadRuntimes();
  }, [reloadRuntimes]);

  const refresh = useCallback(async () => {
    if (!bridge) return;
    setBusy('probe');
    try {
      const result = await bridge.probe(runtimeId);
      setAvailability(result.availability);
    } finally {
      setBusy(null);
    }
  }, [bridge, runtimeId]);

  useEffect(() => {
    if (enabled) void refresh();
  }, [enabled, refresh]);

  if (!bridge) return null;

  function handleToggleEnabled() {
    const next = !enabled;
    setEnabled(next);
    setAcpEnabled(next);
    setMessage(null);
    if (!next) void bridge!.teardown();
  }

  function handleSelectRuntime(nextRuntimeId: string) {
    if (nextRuntimeId === runtimeId) return;
    setRuntimeId(nextRuntimeId);
    setAcpRuntimeId(nextRuntimeId);
    setAvailability(null);
    setMessage(null);
    // The live adapter belongs to the previous runtime.
    void bridge!.teardown();
  }

  function handleToggleAllowTools() {
    const next = !allowTools;
    setAllowTools(next);
    setAcpAllowsTools(next);
    // Capabilities are negotiated at initialize, so this needs a fresh process.
    void bridge!.setAllowTools(next);
  }

  async function handleInstallAdapter() {
    if (!selectedRuntime) return;
    setBusy('install');
    setMessage(null);
    try {
      const result = await bridge!.installAdapter(selectedRuntime.id);
      setMessage(
        result.ok
          ? { text: `Installed ${selectedRuntime.adapterPackage}.`, isError: false }
          : { text: result.log.slice(-300) || 'Install failed.', isError: true },
      );
    } finally {
      setBusy(null);
      void refresh();
    }
  }

  async function handleTest() {
    setBusy('test');
    setMessage(null);
    try {
      const result = await bridge!.prompt({
        runtimeId,
        promptBlocks: [{ type: 'text', text: 'Reply with exactly: OK' }],
      });
      setMessage(
        result.ok
          ? { text: `Working — ${selectedRuntime?.label} replied "${(result.text ?? '').trim().slice(0, 60)}"`, isError: false }
          : { text: result.error ?? 'The test failed.', isError: true },
      );
    } finally {
      setBusy(null);
      void refresh();
    }
  }

  function renderAction() {
    if (!selectedRuntime) return null;
    switch (availability) {
      case 'vendor-missing':
        return (
          <button type="button" className="primary-button" onClick={() => void bridge!.installVendor(selectedRuntime.id)}>
            Install the {selectedRuntime.label} CLI
          </button>
        );
      case 'adapter-missing':
        return (
          <button type="button" className="primary-button" disabled={busy === 'install'} onClick={() => void handleInstallAdapter()}>
            {busy === 'install' ? 'Installing…' : 'Install the ACP adapter'}
          </button>
        );
      case 'logged-out':
        return (
          <button type="button" className="primary-button" onClick={() => void bridge!.signIn(selectedRuntime.id)}>
            Sign in to {selectedRuntime.label}
          </button>
        );
      case 'ready':
        return (
          <button type="button" className="primary-button" disabled={busy === 'test'} onClick={() => void handleTest()}>
            {busy === 'test' ? 'Testing…' : 'Test connection'}
          </button>
        );
      default:
        return null;
    }
  }

  return (
    <section>
      <div className="section-label">Use your own AI subscription</div>
      <div className="glass-card settings-card">
        <div className="toggle-row">
          <div>
            <div className="toggle-copy-title">Borrow a subscription</div>
            <div className="toggle-copy-body">
              Already paying for Claude Pro or ChatGPT Plus? Teachy can use that instead of asking for
              OpenRouter credits. Your login stays in the CLI — Teachy never sees a token.
            </div>
          </div>
          <button
            type="button"
            className={`switch ${enabled ? 'is-on' : ''}`}
            onClick={handleToggleEnabled}
            aria-pressed={enabled}
            aria-label="Use your own AI subscription"
          >
            <span className="switch-thumb" />
          </button>
        </div>

        {enabled ? (
          <>
            <div className="chip-row" style={{ marginTop: 12 }}>
              {runtimes.map((runtime) => (
                <button
                  key={runtime.id}
                  type="button"
                  className={`chip ${runtime.id === runtimeId ? 'is-active' : ''}`}
                  onClick={() => handleSelectRuntime(runtime.id)}
                >
                  {runtime.label}
                </button>
              ))}
            </div>

            <p className="field-hint" style={{ marginTop: 8 }}>
              {busy === 'probe'
                ? `Checking ${selectedRuntime?.label ?? '…'}…`
                : availability && selectedRuntime
                  ? AVAILABILITY_COPY[availability](selectedRuntime)
                  : 'Not checked yet'}
            </p>

            <div className="field-row" style={{ marginTop: 8 }}>
              {renderAction()}
              <button type="button" className="quiet-button" onClick={() => void refresh()}>
                Recheck
              </button>
            </div>

            <p className="field-hint" style={{ marginTop: 8 }}>
              Got an internal coding agent at work? If it speaks ACP over stdio, drop a small JSON
              file describing it and it shows up here alongside Claude and Codex — nothing leaves
              whatever perimeter that tool already enforces.{' '}
              <button
                type="button"
                className="quiet-button"
                onClick={() => {
                  void bridge!.openHarnessFolder().then(() => reloadRuntimes());
                }}
              >
                Add your own agent
              </button>
            </p>

            {harnessErrors.length > 0 ? (
              <p className="field-hint" style={{ color: '#ff6b6b' }}>
                {harnessErrors.join(' ')}
              </p>
            ) : null}

            <div className="toggle-row" style={{ marginTop: 12 }}>
              <div>
                <div className="toggle-copy-title">Let the agent use tools</div>
                <div className="toggle-copy-body">
                  Off by default. On, {selectedRuntime?.label ?? 'the agent'} can read and write files and
                  run commands on this computer.
                </div>
              </div>
              <button
                type="button"
                className={`switch ${allowTools ? 'is-on' : ''}`}
                onClick={handleToggleAllowTools}
                aria-pressed={allowTools}
                aria-label="Let the agent use tools"
              >
                <span className="switch-thumb" />
              </button>
            </div>

            {message ? (
              <p className="field-hint" style={{ color: message.isError ? '#ff6b6b' : undefined }}>
                {message.text}
              </p>
            ) : null}
          </>
        ) : null}
      </div>
    </section>
  );
}
