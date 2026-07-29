import { useCallback, useEffect, useRef } from 'react';
import {
  buildCompanionSystemPrompt,
  parseModelReply,
  resolvePointTagToScreenPixel,
  streamCompanionReply,
  type ConversationTurn,
} from './companion';
import type { CapturedScreen, TeachyConfigSnapshot } from '../types/global';
import { DEFAULT_CHAT_MODEL } from './models';
import { describeFailureForLearner } from './failureMessages';
import {
  advanceAskPath,
  recordCoachMove,
  resolvePathTool,
  type ActiveAskPath,
} from './askPath';
import { applyThinkToAskPath } from './agentThink';
import { initializeStackRegistry, matchStackTool, type StackTool } from './stackRegistry';
import {
  buildLearnerMemoryPromptSection,
  type LearnerMemorySnapshot,
} from './learnerMemory';
import {
  buildMemoryLogPromptSection,
  buildSoulPromptSection,
  createMemoryEntry,
  EMPTY_DURABLE_STATE,
  type DurableAgentState,
} from './agentMemory';
import {
  advancePlanIfNeeded,
  buildPlanPromptSection,
  generateAgentPlan,
  type AgentPlan,
} from './agentPlan';

const MAX_REMEMBERED_TURNS = 20;
const HEARTBEAT_INTERVAL_MS = 4 * 60 * 1000;

interface MachineInventorySnapshot {
  probedAt: string | null;
  tools: Array<{ id: string; status: string; catalogId?: string | null }>;
}

/**
 * 'installed' | 'absent' for a stack tool, or null when the machine has never
 * been probed — the prompt then says nothing rather than guessing.
 */
function toolInstalledState(
  inventory: MachineInventorySnapshot | null,
  tool: StackTool | null,
): 'installed' | 'absent' | null {
  if (!inventory?.probedAt || !tool) {
    return null;
  }
  const isInstalled = inventory.tools.some(
    (entry) => (entry.catalogId === tool.id || entry.id === tool.id) && entry.status === 'installed',
  );
  return isInstalled ? 'installed' : 'absent';
}

function platformLabelForPrompt(): string {
  if (typeof navigator === 'undefined') {
    return 'computer';
  }
  return /Mac|iPhone|iPod|iPad/.test(navigator.platform) ? 'Mac' : 'Windows PC';
}

/**
 * Always-on coach loop — OpenClaw-grade for teaching:
 * SOUL + durable memory + stack lock + plan + think scratchpad + optional hands.
 */
export function useCompanionLoop(courseTeachBackCallback?: (userAnswer: string) => void) {
  const isHandlingTurnRef = useRef(false);
  const conversationHistoryRef = useRef<ConversationTurn[]>([]);
  const askPathRef = useRef<ActiveAskPath | null>(null);
  const planRef = useRef<AgentPlan | null>(null);
  const memoryLogRef = useRef(EMPTY_DURABLE_STATE.memoryLog);
  const lastUserActivityRef = useRef(Date.now());
  /** Filled once at startup; read synchronously at ask time (never awaited mid-turn). */
  const machineInventoryRef = useRef<MachineInventorySnapshot | null>(null);

  const runCompanionTurnRef = useRef<
    (userQuestion: string, isUserInitiated: boolean, isHeartbeat?: boolean) => Promise<void>
  >();

  useEffect(() => {
    const teachy = window.teachy;
    if (!teachy) {
      return;
    }

    let restingOverlayMode: 'idle' | 'hidden' = 'idle';
    let heartbeatTimer: number | undefined;

    function setOverlay(mode: string, statusText?: string, bodyText?: string) {
      teachy?.overlay.send({ type: 'set-mode', mode, statusText, bodyText });
    }

    function restOverlay() {
      setOverlay(restingOverlayMode);
    }

    async function persistAgentState() {
      if (!teachy) {
        return;
      }
      const state: DurableAgentState = {
        askPath: askPathRef.current,
        plan: planRef.current,
        conversation: conversationHistoryRef.current.slice(-40),
        memoryLog: memoryLogRef.current.slice(-80),
        updatedAt: new Date().toISOString(),
      };
      try {
        await teachy.invoke('set-agent-state', state as unknown as Record<string, unknown>);
      } catch {
        // Windows sidecar may not know this command yet — memory still lives in-session.
      }
    }

    void (async () => {
      try {
        const config = await teachy.invoke<TeachyConfigSnapshot>('get-config');
        restingOverlayMode = config.showTeachyCursor ? 'idle' : 'hidden';
        restOverlay();
      } catch {
        restOverlay();
      }

      try {
        // Centrally-synced tool catalog (decision 0021). `source: 'none'`
        // (nothing synced yet) or a host that doesn't know the command keeps
        // the compiled-in stackRegistry.json — that copy IS the fallback.
        const catalog = await teachy.invoke<{ source: string; tools: StackTool[] }>('get-tool-catalog');
        if (catalog?.source === 'synced') {
          initializeStackRegistry(catalog.tools);
        }
      } catch {
        // Windows sidecar without catalog support / first run — fallback holds.
      }

      try {
        machineInventoryRef.current =
          await teachy.invoke<MachineInventorySnapshot>('get-machine-inventory');
      } catch {
        // No probe on this host yet — installed-awareness stays silent.
      }

      try {
        const durable = await teachy.invoke<DurableAgentState>('get-agent-state');
        if (durable?.askPath) {
          askPathRef.current = durable.askPath;
        }
        if (durable?.plan) {
          planRef.current = durable.plan;
        }
        if (Array.isArray(durable?.conversation) && durable.conversation.length > 0) {
          conversationHistoryRef.current = durable.conversation;
        }
        if (Array.isArray(durable?.memoryLog)) {
          memoryLogRef.current = durable.memoryLog;
        }
      } catch {
        // first run / host without persistence
      }
    })();

    function rememberTurn(role: 'user' | 'assistant', text: string) {
      conversationHistoryRef.current.push({ role, text });
      while (conversationHistoryRef.current.length > MAX_REMEMBERED_TURNS) {
        conversationHistoryRef.current.shift();
      }
    }

    async function runCompanionTurn(
      userQuestion: string,
      isUserInitiated: boolean,
      isHeartbeat = false,
    ) {
      if (isUserInitiated && courseTeachBackCallback) {
        courseTeachBackCallback(userQuestion);
        return;
      }

      if (isHandlingTurnRef.current) {
        return;
      }
      isHandlingTurnRef.current = true;
      if (!isHeartbeat) {
        lastUserActivityRef.current = Date.now();
      }

      try {
        const apiKey = await teachy!.invoke<string | null>('get-api-key');
        if (!apiKey) {
          if (!isHeartbeat) {
            setOverlay('responding', undefined, 'Add your free OpenRouter API key in the Teachy panel first.');
            window.setTimeout(restOverlay, 6000);
          }
          return;
        }

        if (isHeartbeat && !askPathRef.current) {
          return;
        }

        setOverlay('thinking', isHeartbeat ? 'checking in…' : 'looking at your screen…');

        const capturedScreen = await teachy!.invoke<CapturedScreen>('capture-screen', {
          includeElements: true,
        });

        setOverlay('thinking', 'thinking…');

        const config = await teachy!.invoke<TeachyConfigSnapshot>('get-config');
        const modelIdentifier = config.chatModel ?? DEFAULT_CHAT_MODEL;

        const matchedTool = isHeartbeat ? null : matchStackTool(userQuestion);
        if (!isHeartbeat) {
          askPathRef.current = advanceAskPath(askPathRef.current, userQuestion, matchedTool);
        }
        const lockedTool = resolvePathTool(askPathRef.current) ?? matchedTool;

        const lockedToolInstalledState = toolInstalledState(machineInventoryRef.current, lockedTool);

        // Fresh stack lock → count-only telemetry (toolId alone) and a memory
        // entry so future turns know the recommendation was already made —
        // the no-renag history, riding the existing memoryLog injection.
        if (!isHeartbeat && lockedTool && askPathRef.current?.stickyTurns === 1) {
          teachy!.recordEvent('tool_recommended', { toolId: lockedTool.id });
          memoryLogRef.current = [
            ...memoryLogRef.current,
            createMemoryEntry(
              'turn',
              `Recommended ${lockedTool.displayName}${
                lockedToolInstalledState ? ` (${lockedToolInstalledState} on this machine)` : ''
              } — do not re-pitch it, continue the path.`,
              lockedTool.id,
            ),
          ].slice(-80);
        }

        // Fresh stack lock → generate a short agent plan once.
        if (
          !isHeartbeat &&
          lockedTool &&
          askPathRef.current?.stickyTurns === 1 &&
          !planRef.current
        ) {
          try {
            planRef.current = await generateAgentPlan({
              apiKey,
              modelIdentifier,
              userGoal: askPathRef.current.goalInOneLine,
              lockedTool,
            });
            if (planRef.current) {
              memoryLogRef.current = [
                ...memoryLogRef.current,
                createMemoryEntry(
                  'plan',
                  `Plan "${planRef.current.title}" (${planRef.current.steps.length} steps)`,
                  lockedTool.id,
                ),
              ].slice(-80);
            }
          } catch {
            planRef.current = null;
          }
        }

        let learnerMemorySection = '';
        try {
          const learnerModel = await teachy!.invoke<LearnerMemorySnapshot>('get-learner-model');
          learnerMemorySection = buildLearnerMemoryPromptSection(learnerModel);
        } catch {
          learnerMemorySection = buildLearnerMemoryPromptSection(null);
        }

        const heartbeatAddendum = isHeartbeat
          ? `

HEARTBEAT TURN: The learner did not speak. Look at the screen + ACTIVE ASK PATH.
If they seem stuck mid-path, give ONE short nudge. If they are fine or idle on purpose, reply with exactly HEARTBEAT_OK and nothing else.`
          : '';

        const systemPrompt =
          buildCompanionSystemPrompt(
            capturedScreen.width,
            capturedScreen.height,
            capturedScreen.elements,
            capturedScreen.circledGridCells,
            {
              platformLabel: platformLabelForPrompt(),
              lockedTool,
              overrideNote: askPathRef.current?.overrideNote ?? null,
              lockedToolInstalledState,
              askPath: askPathRef.current,
              learnerMemorySection:
                `${buildSoulPromptSection()}\n${learnerMemorySection}\n${buildMemoryLogPromptSection(memoryLogRef.current)}\n${buildPlanPromptSection(planRef.current)}${heartbeatAddendum}`,
            },
          );

        const promptUserQuestion = isHeartbeat
          ? 'HEARTBEAT — check whether I am stuck and nudge only if needed.'
          : userQuestion;

        const fullReplyText = await streamCompanionReply(
          apiKey,
          modelIdentifier,
          systemPrompt,
          promptUserQuestion,
          capturedScreen.jpegBase64,
          (partialText) => {
            setOverlay('responding', undefined, parseModelReply(partialText).spokenText);
          },
          conversationHistoryRef.current,
        );

        const parsedReply = parseModelReply(fullReplyText);

        if (isHeartbeat && /^HEARTBEAT_OK\b/i.test(parsedReply.spokenText.trim())) {
          memoryLogRef.current = [
            ...memoryLogRef.current,
            createMemoryEntry('heartbeat', 'HEARTBEAT_OK'),
          ].slice(-80);
          await persistAgentState();
          restOverlay();
          return;
        }

        setOverlay('responding', undefined, parsedReply.spokenText);

        if (!isHeartbeat) {
          rememberTurn('user', userQuestion);
        }
        rememberTurn('assistant', parsedReply.spokenText);

        if (askPathRef.current) {
          askPathRef.current = applyThinkToAskPath(askPathRef.current, parsedReply.thinkScratchpad);
          const advanced = advancePlanIfNeeded(
            askPathRef.current,
            planRef.current,
            parsedReply.thinkScratchpad?.next ?? null,
          );
          askPathRef.current = advanced.path;
          planRef.current = advanced.plan;
          askPathRef.current = recordCoachMove(askPathRef.current, parsedReply.spokenText);
        }

        memoryLogRef.current = [
          ...memoryLogRef.current,
          createMemoryEntry(
            isHeartbeat ? 'heartbeat' : 'turn',
            parsedReply.spokenText,
            lockedTool?.id,
          ),
        ].slice(-80);

        await persistAgentState();

        void teachy!.invoke('speak', { text: parsedReply.spokenText });

        if (parsedReply.pointTag) {
          const targetPoint = resolvePointTagToScreenPixel(parsedReply.pointTag, capturedScreen);
          if (targetPoint) {
            teachy!.overlay.send({
              type: 'point-at',
              point: targetPoint,
              label: parsedReply.pointTag.label,
            });
          }
        }

        const wordCount = parsedReply.spokenText.split(/\s+/).filter(Boolean).length;
        const estimatedSpeechSeconds = Math.min(30, Math.max(3, 1.5 + wordCount * 0.38));
        window.setTimeout(restOverlay, estimatedSpeechSeconds * 1000);
      } catch (turnError) {
        if (!isHeartbeat) {
          setOverlay('responding', undefined, describeFailureForLearner(turnError, 'answer that'));
          window.setTimeout(restOverlay, 7000);
        }
      } finally {
        isHandlingTurnRef.current = false;
      }
    }

    runCompanionTurnRef.current = runCompanionTurn;

    heartbeatTimer = window.setInterval(() => {
      const idleMs = Date.now() - lastUserActivityRef.current;
      if (idleMs < HEARTBEAT_INTERVAL_MS - 5_000) {
        return;
      }
      if (!askPathRef.current) {
        return;
      }
      void runCompanionTurn('HEARTBEAT', false, true);
    }, HEARTBEAT_INTERVAL_MS);

    const unsubscribePressed = teachy.on('ptt-pressed', () => {
      setOverlay('listening', 'listening…');
    });

    const unsubscribeError = teachy.on('ptt-error', (payload) => {
      const message = (payload as { message?: string })?.message ?? 'Microphone unavailable.';
      setOverlay('responding', undefined, message);
      window.setTimeout(restOverlay, 6000);
    });

    const unsubscribeTranscript = teachy.on('transcript', (payload) => {
      const transcript = payload as { ok: boolean; text?: string; message?: string };

      if (!transcript.ok || !transcript.text) {
        setOverlay('responding', undefined, transcript.message ?? "I couldn't catch that.");
        window.setTimeout(restOverlay, 6000);
        return;
      }

      void runCompanionTurn(transcript.text, true, false);
    });

    return () => {
      if (heartbeatTimer) {
        window.clearInterval(heartbeatTimer);
      }
      unsubscribePressed?.();
      unsubscribeError?.();
      unsubscribeTranscript?.();
    };
  }, [courseTeachBackCallback]);

  const handleTypedQuestion = useCallback((typedQuestion: string) => {
    if (runCompanionTurnRef.current) {
      void runCompanionTurnRef.current(typedQuestion, true, false);
    }
  }, []);

  return { handleTypedQuestion };
}
