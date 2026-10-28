/**
 * Giskard Assistant VSCode Extension — Provider: Custom OpenAI-compatible API
 * Copyright (C) 2025-2026 Giskard Project
 */

import { fetchModelsFromEndpoint } from './modelList';
import { fetchOpenAiCompatibleModels } from './openAiCompat';

/**
 * Servidores self-hosted (vLLM, LM Studio, llama.cpp, LocalAI…) suelen exponer
 * /v1/models, pero algunos solo /models. Se prueban ambos sin asumir /v1.
 */
export async function fetchCustomModels(baseUrl: string, apiKey?: string): Promise<string[]> {
    const models = await fetchModelsFromEndpoint(baseUrl, 'custom', apiKey);
    if (models.length > 0) return models;
    return fetchOpenAiCompatibleModels(baseUrl, apiKey);
}
