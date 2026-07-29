// Single OpenRouter access point.
//
// Previously the endpoint, auth headers, and the HTTP-Referer were copy-pasted
// into companion.ts, agentLoop.ts, and courseVerifier.ts — three places to edit
// for any header/referer/endpoint change, and three chances to drift. Callers
// still own their response handling (SSE stream vs. single JSON), which
// legitimately differs; only the request plumbing is shared here.

import { postAcpChat, shouldRouteThroughAcp } from './acpClient';

export const OPENROUTER_CHAT_ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions';

const OPENROUTER_REFERER = 'https://teachy-ashy-two.vercel.app/';

export function buildOpenRouterHeaders(apiKey: string): Record<string, string> {
  return {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
    'HTTP-Referer': OPENROUTER_REFERER,
    'X-Title': 'Teachy',
  };
}

/**
 * POST a chat-completions request. Returns the raw Response so the caller can
 * stream it (companion/coach) or read it as JSON (verifier/agent).
 */
export function postOpenRouterChat(apiKey: string, body: Record<string, unknown>): Promise<Response> {
  // Borrowed-subscription mode: no HTTP at all. The request goes to a local ACP
  // adapter that answers from the learner's own Claude Pro / ChatGPT session, and
  // comes back in this exact shape — streaming SSE or single JSON — so callers
  // never learn there are two backends.
  if (shouldRouteThroughAcp()) {
    return postAcpChat(body);
  }

  return fetch(OPENROUTER_CHAT_ENDPOINT, {
    method: 'POST',
    headers: buildOpenRouterHeaders(apiKey),
    body: JSON.stringify(body),
  });
}
