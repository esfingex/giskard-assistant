/**
 * Giskard Assistant VSCode Extension — Master Provider Router & Registry
 * Copyright (C) 2025-2026 Giskard Project
 */

import { fetchNvidiaModels } from './nvidiaProvider';
import { fetchDeepseekModels } from './deepseekProvider';
import { fetchKimiModels } from './kimiProvider';
import { fetchQwenModels } from './qwenProvider';
import { fetchOpenRouterModels } from './openrouterProvider';
import { fetchOpenCodeModels } from './opencodeProvider';
import { fetchGiskardSysModels } from './giskardSysProvider';
import { fetchOllamaModels } from './ollamaProvider';
import { fetchOpenAiModels } from './openaiProvider';
import { fetchAnthropicModels } from './anthropicProvider';
import { fetchGeminiModels } from './geminiProvider';
import { fetchCustomModels } from './customProvider';

export * from './nvidiaProvider';
export * from './deepseekProvider';
export * from './kimiProvider';
export * from './qwenProvider';
export * from './openrouterProvider';
export * from './opencodeProvider';
export * from './giskardSysProvider';
export * from './ollamaProvider';
export * from './openaiProvider';
export * from './anthropicProvider';
export * from './geminiProvider';
export * from './customProvider';

/** Unified Model Fetcher Router dispatching requests to provider-specific client modules.
 * @param url   Base URL of the connection.
 * @param tag   Connection tag (e.g. 'nvidia', 'deepseek', 'ollama').
 * @param apiKey Optional API key for authenticated remote providers.
 * @param connType Connection.type: 'local' or 'remote' — primary dispatch signal.
 */
export async function fetchModelsForProvider(
    url: string,
    tag?: string,
    apiKey?: string,
    connType?: 'local' | 'remote'
): Promise<string[]> {
    const cleanUrl = (url || '').toLowerCase().trim();
    const cleanTag = (tag || '').toLowerCase().trim();

    // 1. NVIDIA NIM API
    if (cleanTag.includes('nvidia')) {
        return await fetchNvidiaModels(url, apiKey);
    }

    // 2. DeepSeek API
    if (cleanTag.includes('deepseek')) {
        return await fetchDeepseekModels(url, apiKey);
    }

    // 3. Moonshot Kimi API
    if (cleanTag.includes('kimi') || cleanUrl.includes('moonshot')) {
        return await fetchKimiModels(url, apiKey);
    }

    // 4. Qwen / DashScope API
    if (cleanTag.includes('qwen') || cleanUrl.includes('dashscope')) {
        return await fetchQwenModels(url, apiKey);
    }

    // 5. OpenRouter API (agregador OpenAI-compatible; /models es público)
    if (cleanTag.includes('openrouter') || cleanUrl.includes('openrouter')) {
        return await fetchOpenRouterModels(url, apiKey);
    }

    // 5b. OpenCode Models / Go (OpenAI-compatible; catálogo público con contexto)
    if (
        cleanTag === 'opencode' ||
        cleanTag === 'opencode-go' ||
        cleanUrl.includes('opencode.ai/inference')
    ) {
        return await fetchOpenCodeModels(url, apiKey, {
            includeFree: cleanTag === 'opencode-go'
        });
    }

    // 6. Anthropic (x-api-key + /v1/messages) — antes caía al contrato OpenAI.
    if (cleanTag.includes('anthropic') || cleanUrl.includes('anthropic.com')) {
        return await fetchAnthropicModels(url, apiKey);
    }

    // 7. Google Gemini (API nativa para /models; chat OpenAI-compatible).
    if (
        cleanTag.includes('gemini') ||
        cleanTag.includes('google') ||
        cleanUrl.includes('generativelanguage.googleapis.com')
    ) {
        return await fetchGeminiModels(url, apiKey);
    }

    // 8. OpenAI oficial y custom OpenAI-compatible (vLLM, LM Studio, LocalAI…)
    if (cleanTag.includes('openai') || cleanUrl.includes('api.openai.com')) {
        return await fetchOpenAiModels(url, apiKey);
    }
    if (cleanTag.includes('custom') || cleanTag.includes('localai') || cleanTag.includes('vllm')) {
        return await fetchCustomModels(url, apiKey);
    }

    // 9. Local backends: dispatch by Connection.type first, then tag heuristics
    if (connType === 'local') {
        if (cleanTag.includes('giskard')) {
            return await fetchGiskardSysModels(url);
        }
        // Ollama is the default local backend
        return await fetchOllamaModels(url);
    }

    // 10. Remote connections sin tag conocido: probar proveedores en paralelo
    // y devolver el PRIMER listado no-vacío según el orden de prioridad original.
    if (connType === 'remote') {
        const results = await Promise.allSettled([
            fetchCustomModels(url, apiKey),
            fetchNvidiaModels(url, apiKey),
            fetchDeepseekModels(url, apiKey),
            fetchKimiModels(url, apiKey),
            fetchQwenModels(url, apiKey),
            fetchOpenRouterModels(url, apiKey)
        ]);
        for (const r of results) {
            if (r.status === 'fulfilled' && r.value.length > 0) {
                return r.value;
            }
        }
        return [];
    }

    // 11. Legacy fallback (no connType — backward compatible heuristics)
    if (cleanUrl.includes(':3500') || cleanTag.includes('giskard')) {
        return await fetchGiskardSysModels(url);
    }
    if (cleanUrl.includes(':11434') || cleanTag.includes('ollama')) {
        return await fetchOllamaModels(url);
    }

    // Default Fallback Router
    let models = await fetchNvidiaModels(url, apiKey);
    if (models.length === 0) models = await fetchOllamaModels(url);
    if (models.length === 0) models = await fetchGiskardSysModels(url);

    return models;
}
