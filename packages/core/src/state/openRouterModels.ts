/**
 * Curated OpenRouter chat models shown in Settings.
 *
 * Keep this list in sync with:
 * - leanring-buddy/OpenRouterModelOptions.swift
 * - windows/Teachy.Engine/OpenRouterModelOptions.cs
 *
 * IDs must exist on https://openrouter.ai/api/v1/models. The vitest in
 * openRouterModels.test.ts fails the build when OpenRouter drops one.
 */
export interface OpenRouterModelOption {
  id: string;
  label: string;
  subtitle: string;
  supportsVision: boolean;
}

export const OPENROUTER_MODEL_OPTIONS: readonly OpenRouterModelOption[] = [
  {
    id: 'google/gemini-2.5-flash',
    label: 'Gemini 2.5 Flash',
    subtitle: 'Vision + tools · free default',
    supportsVision: true,
  },
  {
    id: 'anthropic/claude-sonnet-4.6',
    label: 'Claude Sonnet 4.6',
    subtitle: 'Smartest tutor · needs your own key',
    supportsVision: true,
  },
  {
    id: 'anthropic/claude-haiku-4.5',
    label: 'Claude Haiku 4.5',
    subtitle: 'Fast + sharp · needs your own key',
    supportsVision: true,
  },
  {
    id: 'google/gemma-4-26b-a4b-it',
    label: 'Gemma 4 26B',
    subtitle: 'Vision + tools · cheaper',
    supportsVision: true,
  },
  {
    id: 'google/gemini-2.5-flash-lite',
    label: 'Gemini 2.5 Flash Lite',
    subtitle: 'Vision + tools · fast',
    supportsVision: true,
  },
  {
    id: 'qwen/qwen3-vl-30b-a3b-instruct',
    label: 'Qwen3 VL 30B',
    subtitle: 'Vision + tools',
    supportsVision: true,
  },
  {
    id: 'deepseek/deepseek-v4-flash',
    label: 'DeepSeek V4 Flash',
    subtitle: 'Tools only · auto-upgrades for screen',
    supportsVision: false,
  },
] as const;

/** Must stay equal to OPENROUTER_MODEL_OPTIONS[0].id — see state/models.ts. */
export const FREE_TIER_DEFAULT_MODEL_ID = OPENROUTER_MODEL_OPTIONS[0].id;
