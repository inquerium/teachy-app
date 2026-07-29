import { Fragment, useEffect, useState } from 'react';
import { useTeachyConfig } from '../state/useTeachyConfig';
import { DEFAULT_CHAT_MODEL } from '../state/models';
import { OPENROUTER_MODEL_OPTIONS } from '../state/openRouterModels';
import { AcpBrainSection } from './AcpBrainSection';
import './tabs.css';

const PLACEMENT_OPTIONS = [
  { id: 'TopLeft', label: 'Top left' },
  { id: 'TopCenter', label: 'Top center' },
  { id: 'TopRight', label: 'Top right' },
] as const;

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPod|iPad/.test(navigator.platform);

/**
 * The two shells do not share a push-to-talk gesture, and this row used to
 * claim they did — it rendered "Hold Ctrl + Option + Space" on macOS, where the
 * shortcut is a toggle and not a hold, and "+ Space" on Windows, where Space is
 * not part of it at all. Both branches of its platform check also returned
 * 'Ctrl'. Sourced from the same facts the tray tooltip uses.
 */
const PUSH_TO_TALK = IS_MAC
  ? { verb: 'Press', keys: ['Ctrl', 'Option', 'Space'] }
  : { verb: 'Hold', keys: ['Ctrl', 'Alt'] };

interface SettingsTabProps {
  onAskQuestion?: (question: string) => void;
  /** Opens the guided key flow — signup, key creation, validated save. */
  onOpenKeySetup?: () => void;
}

interface BrainStatusSnapshot {
  state: 'off' | 'provisioning' | 'live' | 'no-runtime' | 'error' | 'unavailable';
  detail: string;
  catalogPagesUpserted: number;
}

interface ToolCatalogSnapshot {
  source: 'synced' | 'none';
  lastSyncAt: string | null;
  tools: unknown[];
}

const BRAIN_STATE_TITLES: Record<BrainStatusSnapshot['state'], string> = {
  live: 'Live',
  provisioning: 'Starting…',
  off: 'Off',
  'no-runtime': 'Off — no runtime',
  error: 'Error',
  unavailable: 'Not on this platform yet',
};

export function SettingsTab({ onAskQuestion, onOpenKeySetup }: SettingsTabProps) {
  const { config, updateConfig } = useTeachyConfig();
  const [questionDraft, setQuestionDraft] = useState('');
  const [brainStatus, setBrainStatus] = useState<BrainStatusSnapshot | null>(null);
  const [toolCatalog, setToolCatalog] = useState<ToolCatalogSnapshot | null>(null);

  // Which degradation is active is always shown, never silent: brain off,
  // catalog on bundled fallback, or everything live (decision 0019 ladder).
  useEffect(() => {
    let isMounted = true;
    void (async () => {
      try {
        const status = await window.teachy?.invoke<BrainStatusSnapshot>('brain-status');
        if (isMounted && status) {
          setBrainStatus(status);
        }
      } catch {
        if (isMounted) {
          setBrainStatus({ state: 'unavailable', detail: 'The local brain ships on Mac first.', catalogPagesUpserted: 0 });
        }
      }
      try {
        const catalog = await window.teachy?.invoke<ToolCatalogSnapshot>('get-tool-catalog');
        if (isMounted && catalog) {
          setToolCatalog(catalog);
        }
      } catch {
        // Host without catalog support — the compiled-in registry is in use.
      }
    })();
    return () => {
      isMounted = false;
    };
  }, []);

  const catalogDescription =
    toolCatalog?.source === 'synced'
      ? `Tool catalog: ${toolCatalog.tools.length} tools, synced ${toolCatalog.lastSyncAt ? new Date(toolCatalog.lastSyncAt).toLocaleDateString() : 'recently'}.`
      : 'Tool catalog: built-in copy (nothing synced yet — updates land automatically).';

  function handleAskQuestion() {
    const trimmedQuestion = questionDraft.trim();
    if (trimmedQuestion.length === 0 || !onAskQuestion) {
      return;
    }
    setQuestionDraft('');
    onAskQuestion(trimmedQuestion);
  }

  /**
   * Says what actually happened to the key, never what we hoped happened. The
   * Windows sidecar omits `isKeyEncrypted` because DPAPI there is unconditional;
   * only an explicit `false` from the Mac host means it is sitting in the clear,
   * and that case has to be visible rather than papered over.
   */
  const keyStorageDescription =
    config?.isKeyEncrypted === false
      ? 'saved on this machine but NOT encrypted — no keychain was available'
      : "encrypted in this machine's keychain";

  const currentModelLabel = OPENROUTER_MODEL_OPTIONS.find(
    (modelOption) => modelOption.id === config?.chatModel,
  )?.label ?? OPENROUTER_MODEL_OPTIONS[0].label;

  return (
    <div className="settings-stack">
      <div className="glass-card settings-card">
        <div className="hotkey-row">
          <span>{PUSH_TO_TALK.verb}</span>
          {PUSH_TO_TALK.keys.map((key, keyIndex) => (
            <Fragment key={key}>
              {keyIndex > 0 && <span className="hotkey-plus">+</span>}
              <span className="keycap">{key}</span>
            </Fragment>
          ))}
          <span>and talk — Teachy shows what to do; you do it</span>
        </div>
      </div>

      <section>
        <div className="section-label">Ask Teachy</div>
        <div className="field-row">
          <input
            className="text-field"
            type="text"
            placeholder="Ask what to do next on your screen…"
            value={questionDraft}
            onChange={(changeEvent) => setQuestionDraft(changeEvent.target.value)}
            onKeyDown={(keyEvent) => {
              if (keyEvent.key === 'Enter') {
                handleAskQuestion();
              }
            }}
          />
          <button
            type="button"
            className="primary-button"
            onClick={handleAskQuestion}
            disabled={questionDraft.trim().length === 0}
          >
            Ask
          </button>
        </div>
      </section>

      <AcpBrainSection />

      <section>
        <div className="section-label">AI Brain</div>
        <div className="glass-card settings-card">
          <div className="brain-header">
            <div className="brain-state">
              <span className={`brain-dot ${config?.hasApiKey ? 'is-connected' : ''}`} />
              <span className="brain-state-title">
                {config?.hasApiKey ? 'Connected' : 'No key yet'}
              </span>
            </div>
            <button
              type="button"
              className={config?.hasApiKey ? 'secondary-button' : 'primary-button'}
              onClick={() => onOpenKeySetup?.()}
            >
              {config?.hasApiKey ? 'Replace key' : 'Set up my key'}
            </button>
          </div>

          <p className="field-hint">
            {config?.hasApiKey
              ? `Your own OpenRouter account and key, ${keyStorageDescription}. Replacing it checks the new key works before anything is overwritten.`
              : 'Teachy needs a model to think with. It opens OpenRouter, shows you how to make a free key, and checks that key before saving it.'}
          </p>

          <div className="brain-divider" />

          <label className="brain-model">
            <span className="section-label">Model</span>
            <select
              className="model-picker"
              value={config?.chatModel ?? DEFAULT_CHAT_MODEL}
              onChange={(changeEvent) => void updateConfig({ chatModel: changeEvent.target.value })}
            >
              {OPENROUTER_MODEL_OPTIONS.map((modelOption) => (
                <option key={modelOption.id} value={modelOption.id}>
                  {modelOption.label} — {modelOption.subtitle}
                </option>
              ))}
            </select>
          </label>
        </div>
      </section>

      <section>
        <div className="section-label">Local Brain</div>
        <div className="glass-card settings-card">
          <div className="brain-header">
            <div className="brain-state">
              <span className={`brain-dot ${brainStatus?.state === 'live' ? 'is-connected' : ''}`} />
              <span className="brain-state-title">
                {BRAIN_STATE_TITLES[brainStatus?.state ?? 'off']}
              </span>
            </div>
          </div>
          <p className="field-hint">
            {brainStatus?.detail ?? 'Checking…'} {catalogDescription} Everything stays on this
            machine; Teachy recommends tools but never runs them for you.
          </p>
        </div>
      </section>

      <section>
        <div className="section-label">Position</div>
        <div className="glass-card settings-card">
          <div className="chip-row">
            {PLACEMENT_OPTIONS.map((option) => (
              <button
                key={option.id}
                type="button"
                className={`chip ${config?.notchPlacement === option.id ? 'is-selected' : ''}`}
                onClick={() => {
                  window.teachy?.notch.applyPlacement(option.id);
                  void updateConfig({ notchPlacement: option.id });
                }}
              >
                {option.label}
              </button>
            ))}
          </div>
          <p className="field-hint">
            Or just drag the notch anywhere on screen — Teachy remembers where you put it.
          </p>
        </div>
      </section>

      <section>
        <div className="section-label">Companion</div>
        <div className="glass-card settings-card">
          <div className="toggle-row">
            <div>
              <div className="toggle-copy-title">Show Teachy</div>
              <div className="toggle-copy-body">
                Keep the cursor companion on screen, trailing your pointer.
              </div>
            </div>
            <button
              type="button"
              className={`switch ${config?.showTeachyCursor ? 'is-on' : ''}`}
              onClick={() => void updateConfig({ showTeachyCursor: !config?.showTeachyCursor })}
              aria-pressed={config?.showTeachyCursor ?? false}
              aria-label="Show Teachy cursor"
            >
              <span className="switch-thumb" />
            </button>
          </div>
        </div>
      </section>

      <div className="settings-footer">
        <span>{config?.hasApiKey ? `● ready · ${currentModelLabel}` : '● no key yet'}</span>
        <button
          type="button"
          className="quiet-button"
          onClick={() => void window.teachy?.invoke('quit')}
        >
          Quit Teachy
        </button>
      </div>
    </div>
  );
}
