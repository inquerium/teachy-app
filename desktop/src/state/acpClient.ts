// Makes a borrowed subscription look exactly like OpenRouter to the rest of the app.
//
// Every caller — companion, courseVerifier, agentPlan, agentLoop — goes through
// `postOpenRouterChat` and gets back a `Response` it either streams as SSE or
// reads as JSON. So rather than teaching four callers about ACP, this module
// takes an OpenAI-shaped request body, runs it through the ACP adapter, and
// synthesises a `Response` in exactly the shape they already handle. Nothing
// downstream changes.
//
// The translation functions are exported separately because they're pure, and
// pure is testable — which matters, since a mistake here is silent (a dropped
// screenshot just makes the tutor vaguer, it doesn't throw).

export type AcpAvailability =
  | 'ready'
  | 'logged-out'
  | 'adapter-missing'
  | 'vendor-missing'
  | 'unknown';

export interface AcpRuntimeSummary {
  id: string;
  label: string;
  subscriptionName: string;
  adapterPackage: string;
  vendorCommand: string;
  /** A bring-your-own harness — an internal company agent, or an adapter Teachy doesn't ship. */
  isCustom: boolean;
}

export interface AcpProbeResult {
  runtimeId: string;
  availability: AcpAvailability;
  adapterPath?: string | null;
  vendorPath?: string | null;
  error?: string;
}

export interface AcpContentBlock {
  type: 'text' | 'image';
  text?: string;
  mimeType?: string;
  data?: string;
}

const ENABLED_KEY = 'teachy.acp.enabled';
const RUNTIME_KEY = 'teachy.acp.runtimeId';
const ALLOW_TOOLS_KEY = 'teachy.acp.allowTools';

export function isAcpEnabled(): boolean {
  try {
    return localStorage.getItem(ENABLED_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setAcpEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(ENABLED_KEY, String(enabled));
  } catch {
    /* private mode / storage disabled — the feature just stays off */
  }
}

export function acpRuntimeId(): string {
  try {
    return localStorage.getItem(RUNTIME_KEY) ?? 'claude';
  } catch {
    return 'claude';
  }
}

export function setAcpRuntimeId(runtimeId: string): void {
  try {
    localStorage.setItem(RUNTIME_KEY, runtimeId);
  } catch {
    /* as above */
  }
}

export function acpAllowsTools(): boolean {
  try {
    return localStorage.getItem(ALLOW_TOOLS_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setAcpAllowsTools(allowTools: boolean): void {
  try {
    localStorage.setItem(ALLOW_TOOLS_KEY, String(allowTools));
  } catch {
    /* as above */
  }
}

/** True only when the learner turned it on and the bridge actually exists. */
export function shouldRouteThroughAcp(): boolean {
  return isAcpEnabled() && Boolean(globalThis.window?.teachy?.acp);
}

// ------------------------------------------------------------- translation

/** Pulls base64 + mime out of a data URL, or null if it isn't one. */
export function parseDataUrl(url: string): { mimeType: string; data: string } | null {
  const match = /^data:([^;,]+);base64,(.+)$/s.exec(url);
  if (!match) return null;
  return { mimeType: match[1], data: match[2] };
}

/**
 * OpenAI chat body → ACP content blocks.
 *
 * ACP has no system-prompt field and no multi-turn message array on a single
 * prompt, so the whole conversation is flattened into one prompt. Ordering is
 * deliberate: the no-tools instruction first, then system content, then history,
 * then the final user turn last — several callers demand raw JSON back, and the
 * instruction closest to the end is the one models weight most.
 */
export function openAIBodyToAcpPrompt(
  body: Record<string, unknown>,
  options: { allowTools?: boolean } = {},
): AcpContentBlock[] {
  const messages = Array.isArray(body.messages) ? (body.messages as Array<Record<string, unknown>>) : [];
  const blocks: AcpContentBlock[] = [];

  const preambleParts: string[] = [];
  if (!options.allowTools) {
    preambleParts.push(
      'Answer directly from what you are given. Do not call tools, read or write files, ' +
        'or run commands — this session has no filesystem access and any tool call will be rejected.',
    );
  }

  const systemTexts: string[] = [];
  const historyLines: string[] = [];
  const trailingBlocks: AcpContentBlock[] = [];

  messages.forEach((message, index) => {
    const role = typeof message.role === 'string' ? message.role : 'user';
    const isLast = index === messages.length - 1;
    const content = message.content;

    if (role === 'system') {
      if (typeof content === 'string') systemTexts.push(content);
      return;
    }

    // Only the final user turn keeps its images and its own block; everything
    // before it collapses into a transcript so the agent sees one coherent turn.
    if (!isLast) {
      const flattened = flattenContentToText(content);
      if (flattened) historyLines.push(`${role === 'assistant' ? 'Assistant' : 'User'}: ${flattened}`);
      return;
    }

    if (typeof content === 'string') {
      trailingBlocks.push({ type: 'text', text: content });
      return;
    }
    if (!Array.isArray(content)) return;

    for (const part of content as Array<Record<string, unknown>>) {
      if (part?.type === 'text' && typeof part.text === 'string') {
        trailingBlocks.push({ type: 'text', text: part.text });
        continue;
      }
      if (part?.type === 'image_url') {
        const url = (part.image_url as Record<string, unknown> | undefined)?.url;
        if (typeof url !== 'string') continue;
        const parsed = parseDataUrl(url);
        if (!parsed) continue;
        trailingBlocks.push({ type: 'image', mimeType: parsed.mimeType, data: parsed.data });
      }
    }
  });

  const preamble = [...preambleParts, ...systemTexts].filter(Boolean).join('\n\n');
  if (preamble) blocks.push({ type: 'text', text: preamble });
  if (historyLines.length > 0) {
    blocks.push({ type: 'text', text: `Earlier in this conversation:\n\n${historyLines.join('\n')}` });
  }
  blocks.push(...trailingBlocks);

  // An empty prompt is rejected by the adapters with an unhelpful error.
  if (blocks.length === 0) blocks.push({ type: 'text', text: '(no content)' });
  return blocks;
}

function flattenContentToText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return (content as Array<Record<string, unknown>>)
    .filter((part) => part?.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text as string)
    .join(' ')
    .trim();
}

// --------------------------------------------------------- response shaping

let turnCounter = 0;

/** Unique per renderer turn. Tags chunk events so concurrent turns can't mix. */
export function nextClientTurnId(): string {
  turnCounter += 1;
  return `turn-${turnCounter}`;
}

/** One OpenAI-format SSE frame carrying a text delta. */
export function sseDeltaFrame(text: string): string {
  return `data: ${JSON.stringify({ choices: [{ delta: { content: text }, index: 0 }] })}\n\n`;
}

export const SSE_DONE_FRAME = 'data: [DONE]\n\n';

/** The non-streaming JSON body shape callers parse. */
export function chatCompletionBody(text: string, model: string): Record<string, unknown> {
  return {
    id: 'acp-turn',
    object: 'chat.completion',
    model,
    choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
  };
}

/**
 * Runs the request through ACP and returns an OpenRouter-shaped `Response`.
 *
 * Streaming requests get real incremental frames — the coach's reply appears
 * word by word exactly as it does on the HTTP path, because chunks arrive from
 * the main process as they stream out of the adapter.
 */
export async function postAcpChat(body: Record<string, unknown>): Promise<Response> {
  const bridge = globalThis.window?.teachy?.acp;
  if (!bridge) {
    return new Response(JSON.stringify({ error: { message: 'ACP bridge unavailable.' } }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const promptBlocks = openAIBodyToAcpPrompt(body, { allowTools: acpAllowsTools() });
  const model = typeof body.model === 'string' ? body.model : 'acp';
  const wantsStream = body.stream === true;

  if (!wantsStream) {
    const result = await bridge.prompt({ runtimeId: acpRuntimeId(), promptBlocks });
    if (!result.ok) return acpErrorResponse(result);
    return new Response(JSON.stringify(chatCompletionBody(result.text ?? '', model)), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // The turn id is minted here, not by the main process, so chunks can be
  // filtered from the very first one. The main process only learns its id when
  // the turn *starts*, but its handler doesn't return until the turn *ends* —
  // so a renderer waiting to be told its own id would have to accept everything
  // in between, and a concurrent verifier's text would land in the coach's reply.
  const turnId = nextClientTurnId();
  let unsubscribe: (() => void) | null = null;
  const pendingChunks: string[] = [];
  let pushChunk: ((text: string) => void) | null = null;

  unsubscribe = bridge.onChunk(({ turnId: chunkTurnId, chunk }) => {
    if (chunkTurnId !== turnId) return;
    if (pushChunk) pushChunk(chunk);
    else pendingChunks.push(chunk);
  });

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      pushChunk = (text: string) => controller.enqueue(encoder.encode(sseDeltaFrame(text)));
      for (const buffered of pendingChunks.splice(0)) pushChunk(buffered);

      bridge
        .prompt({ runtimeId: acpRuntimeId(), promptBlocks, turnId })
        .then((result) => {
          if (!result.ok) {
            // Surface the failure inside the stream — callers reading an SSE body
            // never look at the status code once the stream has started.
            controller.enqueue(
              encoder.encode(sseDeltaFrame(`\n[${result.error ?? 'The tutor could not answer.'}]`)),
            );
          }
          controller.enqueue(encoder.encode(SSE_DONE_FRAME));
          controller.close();
        })
        .catch((error: unknown) => {
          controller.enqueue(encoder.encode(sseDeltaFrame(`\n[${String(error)}]`)));
          controller.enqueue(encoder.encode(SSE_DONE_FRAME));
          controller.close();
        })
        .finally(() => {
          unsubscribe?.();
          unsubscribe = null;
        });
    },
    cancel() {
      unsubscribe?.();
      unsubscribe = null;
    },
  });

  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

function acpErrorResponse(result: { error?: string; isAuthRequired?: boolean; isSetupRequired?: boolean }): Response {
  // 401 for "sign in", 503 for "install something" — both are the learner's to
  // fix, and the distinction is what the settings card keys its button off.
  const status = result.isAuthRequired ? 401 : result.isSetupRequired ? 503 : 502;
  return new Response(JSON.stringify({ error: { message: result.error ?? 'ACP request failed.' } }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}
