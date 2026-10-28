/**
 * Giskard Assistant VSCode Extension — Provider: Anthropic API Client
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Anthropic no es OpenAI-compatible: usa x-api-key + anthropic-version y
 * /v1/models devuelve {data:[{id, display_name, …}]}.
 */

import { fetchModelsFromEndpoint } from './modelList';

export const ANTHROPIC_DEFAULT_URL = 'https://api.anthropic.com';

export async function fetchAnthropicModels(
    baseUrl: string = ANTHROPIC_DEFAULT_URL,
    apiKey?: string
): Promise<string[]> {
    return fetchModelsFromEndpoint(baseUrl, 'anthropic', apiKey);
}
