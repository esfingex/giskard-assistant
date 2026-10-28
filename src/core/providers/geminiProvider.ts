/**
 * Giskard Assistant VSCode Extension — Provider: Google Gemini API Client
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Gemini lista modelos en la API nativa (models[].name → "models/gemini-…")
 * y habla chat por el endpoint OpenAI-compatible /v1beta/openai.
 */

import { fetchModelsFromEndpoint } from './modelList';

export const GEMINI_DEFAULT_URL = 'https://generativelanguage.googleapis.com';

export async function fetchGeminiModels(
    baseUrl: string = GEMINI_DEFAULT_URL,
    apiKey?: string
): Promise<string[]> {
    return fetchModelsFromEndpoint(baseUrl, 'gemini', apiKey);
}
