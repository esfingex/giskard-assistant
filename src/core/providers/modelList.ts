/**
 * Giskard Assistant VSCode Extension — Provider: listado de modelos por contrato
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Unifica GET /models de OpenAI-compatible, Anthropic (/v1/models) y Gemini
 * (/v1beta/models?key=…) usando el mismo resolvedor de endpoints que el chat.
 */

import { ProviderModelsResponse, fetchWithTimeout, CLIENT_ID } from '../api';
import { resolveModelsEndpoint } from '../chatTransport';

function normalizeModelId(raw: unknown): string {
    const id = String(raw || '').trim();
    return id.startsWith('models/') ? id.slice('models/'.length) : id;
}

export async function fetchModelsFromEndpoint(
    baseUrl: string,
    tag: string | undefined,
    apiKey?: string,
    timeoutMs: number = 8000
): Promise<string[]> {
    try {
        const endpoint = resolveModelsEndpoint(baseUrl, tag, apiKey || '');
        const headers: Record<string, string> = {
            ...endpoint.headers,
            'X-Client-Id': CLIENT_ID
        };
        const res = await fetchWithTimeout(endpoint.url, { headers }, timeoutMs).catch(() => null);
        if (!res || !res.ok) return [];

        const data = (await res.json().catch(() => null)) as
            | (ProviderModelsResponse & { models?: Array<{ name?: string; id?: string }> })
            | null;
        if (!data) return [];

        const list = Array.isArray(data.data)
            ? data.data
            : Array.isArray(data.models)
              ? data.models
              : [];
        const seen = new Set<string>();
        const models: string[] = [];
        for (const item of list) {
            const id = normalizeModelId(item.id || item.name);
            if (id && !seen.has(id)) {
                seen.add(id);
                models.push(id);
            }
        }
        return models.sort();
    } catch {
        return [];
    }
}
