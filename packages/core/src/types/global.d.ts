export {};

export interface InspectedElement {
  id: number;
  name: string;
  controlType: string;
  centerX: number;
  centerY: number;
  enabled: boolean;
  line: string;
}

export interface CapturedScreen {
  jpegBase64: string;
  width: number;
  height: number;
  circledGridCells: string | null;
  elements: InspectedElement[] | null;
}

export interface TeachyConfigSnapshot {
  hasApiKey: boolean;
  /**
   * Whether the stored key is actually encrypted at rest.
   *
   * Omitted by the Windows sidecar, where DPAPI encryption is unconditional and
   * there is no other outcome to report. The Mac host always sends it, because
   * there it depends on the Keychain being reachable — and the UI must never
   * claim protection that was not applied.
   */
  isKeyEncrypted?: boolean;
  chatModel: string | null;
  showTeachyCursor: boolean;
  notchPlacement: string;
}

export type TeachyEventName =
  | 'ready'
  | 'ptt-pressed'
  | 'ptt-released'
  | 'ptt-error'
  | 'transcript';

declare global {
  interface Window {
    teachy?: {
      /** Toggles whether the transparent Electron window accepts pointer events. */
      setInteractive(isInteractive: boolean): void;
      /** Calls a command on the C# sidecar. */
      invoke<TResult = unknown>(command: string, args?: Record<string, unknown>): Promise<TResult>;
      /** Subscribes to a sidecar event; returns an unsubscribe function. */
      on(eventName: TeachyEventName, listener: (payload: unknown) => void): () => void;
      /** Reads the clipboard as text — used by key setup, on an explicit step. */
      readClipboardText(): Promise<string>;
      /** Records a local product event. Fire-and-forget; never throws. */
      recordEvent(eventName: string, fields?: Record<string, unknown>): void;
      /** Borrowed-subscription brain (Claude Pro / ChatGPT Plus via ACP). */
      acp: {
        listRuntimes(): Promise<{
          runtimes: Array<{
            id: string;
            label: string;
            subscriptionName: string;
            adapterPackage: string;
            vendorCommand: string;
            isCustom: boolean;
          }>;
          /** Problems in hand-written harness files, surfaced rather than swallowed. */
          errors: string[];
        }>;
        /** Creates the custom-harness folder if needed and reveals it. */
        openHarnessFolder(): Promise<string>;
        probe(runtimeId: string): Promise<{
          runtimeId: string;
          availability: 'ready' | 'logged-out' | 'adapter-missing' | 'vendor-missing' | 'unknown';
          adapterPath?: string | null;
          vendorPath?: string | null;
          error?: string;
        }>;
        prompt(request: {
          runtimeId: string;
          promptBlocks: Array<{ type: string; text?: string; mimeType?: string; data?: string }>;
          /** Caller-minted so streamed chunks can be filtered from the first one. */
          turnId?: string;
        }): Promise<{
          ok: boolean;
          turnId: string;
          text?: string;
          error?: string;
          isAuthRequired?: boolean;
          isSetupRequired?: boolean;
        }>;
        setAllowTools(allowTools: boolean): Promise<boolean>;
        installAdapter(runtimeId: string): Promise<{ ok: boolean; log: string }>;
        installVendor(runtimeId: string): Promise<boolean>;
        signIn(runtimeId: string): Promise<boolean>;
        openDocs(runtimeId: string): Promise<boolean>;
        teardown(): Promise<boolean>;
        /** Subscribes to streamed text deltas; returns an unsubscribe function. */
        onChunk(listener: (payload: { turnId: string; chunk: string }) => void): () => void;
      };
      /** Notch window placement — manual drag and preset positioning. */
      notch: {
        moveBy(dx: number, dy: number): void;
        getPosition(): Promise<{ x: number; y: number }>;
        applyPlacement(placement: string): void;
        onOpenRequested(listener: () => void): () => void;
      };
      /** Drives the click-through cursor overlay window. */
      overlay: {
        send(command: Record<string, unknown>): void;
        onCursor(listener: (point: { x: number; y: number }) => void): () => void;
        onState(listener: (state: never) => void): () => void;
        onPointAt(listener: (target: { x: number; y: number; label: string | null }) => void): () => void;
      };
    };
  }
}
