// One source of truth for the default chat model.
//
// The null-config fallback used by the coaching loops MUST equal what the
// Settings dropdown shows as selected. Previously they disagreed: the loops fell
// back to a paid `anthropic/claude-sonnet-4.6` while Settings showed free Gemini,
// so a fresh user's coach silently ran (and billed) Claude while the UI claimed
// Gemini. Keep this equal to OPENROUTER_MODEL_OPTIONS[0] in openRouterModels.ts.
export { FREE_TIER_DEFAULT_MODEL_ID as DEFAULT_CHAT_MODEL } from './openRouterModels';
