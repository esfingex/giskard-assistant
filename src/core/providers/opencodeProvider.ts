/**
 * Giskard Assistant VSCode Extension — Provider: OpenCode Models / Go
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 055: endpoints OpenAI-compatible de OpenCode.
 *
 *   OpenCode Models (pago): https://opencode.ai/inference/openai/v1
 *   OpenCode Go:            https://opencode.ai/inference/go/openai/v1
 *
 * Requieren API key personal (`Authorization: Bearer`). El catálogo es
 * público pero el chat no: los free-tier solo funcionan dentro de OpenCode
 * (403 para clientes externos), por eso `opencode` excluye los gratis y
 * `opencode-go` los incluye (la suscripción Go habilita clientes externos).
 */

import { CLIENT_ID, fetchWithTimeout } from '../api';
import { modelsUrlFor, parseOpenCodeModels } from './opencodeModels';

export const OPENCODE_DEFAULT_URL = 'https://opencode.ai/inference/openai/v1';
export const OPENCODE_GO_DEFAULT_URL = 'https://opencode.ai/inference/go/openai/v1';

const _cachedOpenCodeModels = new Map<string, string[]>();

/** Lista los modelos chat-completions usables y registra su contexto real. */
export async function fetchOpenCodeModels(
    baseUrl: string = OPENCODE_DEFAULT_URL,
    apiKey?: string,
    options: { includeFree?: boolean } = {}
): Promise<string[]> {
    // El chat directo siempre necesita key; sin ella el picker no debe
    // ofrecer modelos que van a fallar con 401.
    if (!apiKey || !apiKey.trim()) return [];

    const modelsUrl = modelsUrlFor(baseUrl);
    const cacheKey = `${modelsUrl}::${options.includeFree ? 'free' : 'paid'}`;
    const cached = _cachedOpenCodeModels.get(cacheKey);
    if (cached && cached.length > 0) return cached;

    try {
        const res = await fetchWithTimeout(
            modelsUrl,
            {
                headers: {
                    'X-Client-Id': CLIENT_ID,
                    Authorization: `Bearer ${apiKey.trim()}`
                }
            },
            10000
        ).catch(() => null);
        if (!res || !res.ok) return [];

        const data = await res.json().catch(() => null);
        const models = parseOpenCodeModels(data, { includeFree: options.includeFree });
        if (models.length > 0) _cachedOpenCodeModels.set(cacheKey, models);
        return models;
    } catch {
        return [];
    }
}
