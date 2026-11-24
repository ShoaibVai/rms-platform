import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModel } from 'ai';
import { createFakeRestaurantModel } from './fake-model.js';
import type { AgentMenuItem } from './types.js';

export interface BranchModelConfig {
  provider: string;
  baseUrl?: string;
  apiKey?: string;
  modelId?: string;
  menuItems: AgentMenuItem[];
  locale?: 'en' | 'bn';
}

/**
 * Per-branch model factory. Provider choice comes from `voice_config`; call
 * sites never branch on a vendor (ADR-005/ADR-012). Self-hosted vLLM/LM Studio
 * works through the same OpenAI-compatible interface.
 */
export function createBranchModel(config: BranchModelConfig): LanguageModel {
  if (config.provider === 'fake') {
    return createFakeRestaurantModel(config.menuItems, { locale: config.locale });
  }
  if (!config.baseUrl || !config.modelId) {
    throw new Error('LLM base URL and model id are required for a non-fake provider');
  }
  const provider = createOpenAICompatible({
    name: 'rms-branch',
    baseURL: config.baseUrl,
    apiKey: config.apiKey,
  });
  return provider(config.modelId);
}
