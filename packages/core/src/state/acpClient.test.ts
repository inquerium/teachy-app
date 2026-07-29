import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  chatCompletionBody,
  openAIBodyToAcpPrompt,
  parseDataUrl,
  postAcpChat,
  setAcpEnabled,
  shouldRouteThroughAcp,
  sseDeltaFrame,
} from './acpClient';

const JPEG_DATA_URL = 'data:image/jpeg;base64,AAAA';
const PNG_DATA_URL = 'data:image/png;base64,BBBB';

/** Minimal in-memory localStorage — vitest runs in node, which has none. */
function installLocalStorage() {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
    clear: () => store.clear(),
  });
}

beforeEach(() => {
  installLocalStorage();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('parseDataUrl', () => {
  it('splits mime type from payload', () => {
    expect(parseDataUrl(JPEG_DATA_URL)).toEqual({ mimeType: 'image/jpeg', data: 'AAAA' });
  });

  it.each([
    ['a bare http url', 'https://example.com/a.png'],
    ['a non-base64 data url', 'data:image/png,notbase64'],
    ['empty', ''],
  ])('returns null for %s', (_label, url) => {
    expect(parseDataUrl(url)).toBeNull();
  });
});

describe('openAIBodyToAcpPrompt', () => {
  it('keeps the screenshot from the final user turn', () => {
    const blocks = openAIBodyToAcpPrompt({
      messages: [
        { role: 'system', content: 'You are Teachy.' },
        {
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: JPEG_DATA_URL } },
            { type: 'text', text: 'Where do I click?' },
          ],
        },
      ],
    });

    const image = blocks.find((block) => block.type === 'image');
    expect(image).toEqual({ type: 'image', mimeType: 'image/jpeg', data: 'AAAA' });
    // The screenshot is the whole point of screen coaching — losing it silently
    // would just make the tutor vague rather than throw.
    expect(blocks.at(-1)).toEqual({ type: 'text', text: 'Where do I click?' });
  });

  it('puts the no-tools instruction first and the system prompt with it', () => {
    const blocks = openAIBodyToAcpPrompt({
      messages: [
        { role: 'system', content: 'You are Teachy.' },
        { role: 'user', content: 'hi' },
      ],
    });
    expect(blocks[0].text).toMatch(/Do not call tools/);
    expect(blocks[0].text).toMatch(/You are Teachy\./);
  });

  it('omits the no-tools instruction when tools are allowed', () => {
    const blocks = openAIBodyToAcpPrompt(
      { messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: 'hi' }] },
      { allowTools: true },
    );
    expect(blocks[0].text).not.toMatch(/Do not call tools/);
  });

  it('flattens earlier turns into a transcript but keeps the last turn whole', () => {
    const blocks = openAIBodyToAcpPrompt({
      messages: [
        { role: 'user', content: 'first question' },
        { role: 'assistant', content: 'first answer' },
        { role: 'user', content: 'second question' },
      ],
    });

    const transcript = blocks.find((block) => block.text?.startsWith('Earlier in this conversation'));
    expect(transcript?.text).toContain('User: first question');
    expect(transcript?.text).toContain('Assistant: first answer');
    expect(blocks.at(-1)).toEqual({ type: 'text', text: 'second question' });
  });

  it('drops images from history so old screenshots do not bloat the turn', () => {
    const blocks = openAIBodyToAcpPrompt({
      messages: [
        { role: 'user', content: [{ type: 'image_url', image_url: { url: PNG_DATA_URL } }] },
        { role: 'assistant', content: 'ok' },
        { role: 'user', content: 'now what' },
      ],
    });
    expect(blocks.filter((block) => block.type === 'image')).toHaveLength(0);
  });

  it('never returns an empty prompt', () => {
    expect(openAIBodyToAcpPrompt({})).toEqual([
      expect.objectContaining({ type: 'text' }),
    ]);
    expect(openAIBodyToAcpPrompt({ messages: [] }).length).toBeGreaterThan(0);
  });
});

describe('response shaping', () => {
  it('emits frames the existing SSE readers can parse', () => {
    const frame = sseDeltaFrame('hello');
    expect(frame.startsWith('data: ')).toBe(true);
    expect(frame.endsWith('\n\n')).toBe(true);
    const parsed = JSON.parse(frame.slice(6));
    expect(parsed.choices[0].delta.content).toBe('hello');
  });

  it('shapes non-streaming bodies like chat completions', () => {
    const body = chatCompletionBody('answer', 'claude') as {
      choices: Array<{ message: { content: string } }>;
    };
    expect(body.choices[0].message.content).toBe('answer');
  });
});

describe('shouldRouteThroughAcp', () => {
  it('stays off when the bridge is missing even if enabled', () => {
    setAcpEnabled(true);
    vi.stubGlobal('window', {});
    expect(shouldRouteThroughAcp()).toBe(false);
  });

  it('routes when enabled and bridged', () => {
    setAcpEnabled(true);
    vi.stubGlobal('window', { teachy: { acp: {} } });
    expect(shouldRouteThroughAcp()).toBe(true);
  });

  it('stays off when disabled', () => {
    setAcpEnabled(false);
    vi.stubGlobal('window', { teachy: { acp: {} } });
    expect(shouldRouteThroughAcp()).toBe(false);
  });
});

describe('postAcpChat', () => {
  function stubBridge(overrides: Record<string, unknown> = {}) {
    const listeners: Array<(payload: { turnId: string; chunk: string }) => void> = [];
    const bridge = {
      prompt: vi.fn(async () => ({ ok: true, turnId: 1, text: 'full answer' })),
      onChunk: vi.fn((listener: (payload: { turnId: string; chunk: string }) => void) => {
        listeners.push(listener);
        return () => void listeners.splice(listeners.indexOf(listener), 1);
      }),
      ...overrides,
    };
    vi.stubGlobal('window', { teachy: { acp: bridge } });
    return { bridge, listeners };
  }

  it('returns a JSON completion for non-streaming requests', async () => {
    stubBridge();
    const response = await postAcpChat({ model: 'x', messages: [{ role: 'user', content: 'hi' }] });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { choices: Array<{ message: { content: string } }> };
    expect(body.choices[0].message.content).toBe('full answer');
  });

  it('streams deltas as SSE for streaming requests', async () => {
    const { listeners } = stubBridge({
      // The caller mints the turn id and the main process echoes it back on every
      // chunk — that is the contract that makes filtering possible from chunk one.
      prompt: vi.fn(async ({ turnId }: { turnId: string }) => {
        for (const listener of listeners) {
          listener({ turnId, chunk: 'Hel' });
          listener({ turnId, chunk: 'lo' });
        }
        return { ok: true, turnId, text: 'Hello' };
      }),
    });

    const response = await postAcpChat({ stream: true, messages: [{ role: 'user', content: 'hi' }] });
    expect(response.headers.get('Content-Type')).toBe('text/event-stream');
    const text = await response.text();

    expect(text).toContain(sseDeltaFrame('Hel'));
    expect(text).toContain(sseDeltaFrame('lo'));
    expect(text.trimEnd().endsWith('data: [DONE]')).toBe(true);
  });

  it('ignores chunks belonging to another turn', async () => {
    // The coach and a course verifier can be mid-turn at the same time. Before the
    // renderer minted its own id it could not filter until its turn had already
    // finished, so the other turn's text landed in the coach's reply.
    const { listeners } = stubBridge({
      prompt: vi.fn(async ({ turnId }: { turnId: string }) => {
        for (const listener of listeners) {
          listener({ turnId: 'turn-from-somewhere-else', chunk: 'WRONG' });
          listener({ turnId, chunk: 'right' });
        }
        return { ok: true, turnId, text: 'right' };
      }),
    });

    const response = await postAcpChat({ stream: true, messages: [{ role: 'user', content: 'hi' }] });
    const text = await response.text();

    expect(text).toContain(sseDeltaFrame('right'));
    expect(text).not.toContain('WRONG');
  });

  it('gives every turn a distinct id', async () => {
    const seen: string[] = [];
    stubBridge({
      prompt: vi.fn(async ({ turnId }: { turnId: string }) => {
        seen.push(turnId);
        return { ok: true, turnId, text: 'ok' };
      }),
    });

    await postAcpChat({ stream: true, messages: [{ role: 'user', content: 'a' }] }).then((r) => r.text());
    await postAcpChat({ stream: true, messages: [{ role: 'user', content: 'b' }] }).then((r) => r.text());

    expect(seen).toHaveLength(2);
    expect(new Set(seen).size).toBe(2);
  });

  it('maps a sign-in failure to 401 so the UI can offer Sign In', async () => {
    stubBridge({
      prompt: vi.fn(async () => ({ ok: false, turnId: 1, error: 'Not signed in.', isAuthRequired: true })),
    });
    const response = await postAcpChat({ messages: [{ role: 'user', content: 'hi' }] });
    expect(response.status).toBe(401);
  });

  it('maps a missing install to 503', async () => {
    stubBridge({
      prompt: vi.fn(async () => ({ ok: false, turnId: 1, error: 'not installed', isSetupRequired: true })),
    });
    const response = await postAcpChat({ messages: [{ role: 'user', content: 'hi' }] });
    expect(response.status).toBe(503);
  });

  it('reports a failed streaming turn inside the stream, not as a silent stop', async () => {
    stubBridge({
      prompt: vi.fn(async () => ({ ok: false, turnId: 1, error: 'Not signed in.', isAuthRequired: true })),
    });
    const response = await postAcpChat({ stream: true, messages: [{ role: 'user', content: 'hi' }] });
    const text = await response.text();
    // Callers stop reading the status once a stream starts, so the failure has to
    // travel in-band or the coach just goes quiet.
    expect(text).toContain('Not signed in.');
    expect(text).toContain('data: [DONE]');
  });

  it('degrades to a 503 response when the bridge is absent', async () => {
    vi.stubGlobal('window', {});
    const response = await postAcpChat({ messages: [{ role: 'user', content: 'hi' }] });
    expect(response.status).toBe(503);
  });
});
