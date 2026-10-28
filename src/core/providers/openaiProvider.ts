/**
 * Giskard Assistant VSCode Extension — Provider: OpenAI API Client
 * Copyright (C) 2025-2026 Giskard Project
 */

import { fetchModelsFromEndpoint } from './modelList';

export const OPENAI_DEFAULT_URL = 'https://api.openai.com/v1';

/** Modelos que no son de chat (embeddings, audio, imágenes…). */
const NON_CHAT = /embed|whisper|tts|dall-e|moderation|transcribe|realtime|audio/i;

export async function fetchOpenAiModels(
    baseUrl: string = OPENAI_DEFAULT_URL,
    apiKey?: string
): Promise<string[]> {
    const models = await fetchModelsFromEndpoint(baseUrl, 'openai', apiKey);
    return models.filter((id) => !NON_CHAT.test(id));
}
