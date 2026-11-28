/**
 * Giskard Assistant VSCode Extension — Core: completación silenciosa
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 120: llamada al modelo SIN vista — colección directa del texto.
 * Desbloquea consumidores que no deben escribir en el chat: generador de
 * commits, compactación con resumen-LLM, notificaciones con resumen.
 * Sin streaming (los proveedores tienen modo no-stream con respuesta JSON
 * simple) y sin tocar el webview.
 */

import { buildChatRequestBody, resolveChatEndpoint } from './chatTransport';
import type { ChatMessage } from './contextWindow';

export interface SilentConnection {
    baseUrl: string;
    apiKey?: string;
    /** tag de la conexión: 'anthropic' | 'gemini' | 'ollama' | openai-compat… */
    tag?: string;
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

function ollamaBase(baseUrl: string): string {
    // la conexión ollama guarda base tipo http://localhost:11434 (o con /v1)
    return baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '');
}

function textFromResponse(protocol: string, json: Record<string, unknown>): string {
    if (protocol === 'anthropic') {
        const parts = (json.content as Array<{ type?: string; text?: unknown }> | undefined) || [];
        return parts
            .filter((p) => p?.type === 'text')
            .map((p) => String(p.text ?? ''))
            .join('');
    }
    const choices = (json.choices as Array<{ message?: { content?: unknown } }> | undefined) || [];
    return String(choices[0]?.message?.content ?? '');
}

/**
 * Completa un turno de forma silenciosa. Devuelve el texto del asistente.
 * Errores: `Error` con mensaje del proveedor (para feedback al consumidor).
 */
export async function silentComplete(
    messages: ChatMessage[],
    conn: SilentConnection,
    model: string,
    deps: { fetchImpl?: FetchLike; maxTokens?: number } = {}
): Promise<string> {
    const doFetch = deps.fetchImpl || fetch;

    // Ollama local: su propia API no-stream
    if (conn.tag === 'ollama' || /:11434/.test(conn.baseUrl)) {
        const base = ollamaBase(conn.baseUrl);
        const res = await doFetch(`${base}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model,
                messages: messages.map((m) => ({ role: m.role, content: m.content })),
                stream: false
            })
        });
        if (!res.ok) throw new Error(`Ollama HTTP ${res.status}`);
        const json = (await res.json()) as { message?: { content?: unknown } };
        return String(json.message?.content ?? '');
    }

    // Remotos vía el transporte compartido (mismo ruteo que el chat)
    const endpoint = resolveChatEndpoint(conn.baseUrl, conn.apiKey || '', conn.tag);
    const body = buildChatRequestBody({
        protocol: endpoint.protocol,
        model,
        messages,
        stream: false,
        maxTokens: deps.maxTokens || 1024
    });
    const res = await doFetch(endpoint.url, {
        method: 'POST',
        headers: endpoint.headers,
        body: JSON.stringify(body)
    });
    if (!res.ok) {
        const preview = (await res.text().catch(() => '')).slice(0, 200);
        throw new Error(`HTTP ${res.status} — ${preview}`);
    }
    const json = (await res.json()) as Record<string, unknown>;
    if (json.error) {
        const err = json.error as { message?: unknown } | string;
        throw new Error(typeof err === 'string' ? err : String(err.message ?? 'error del proveedor'));
    }
    return textFromResponse(endpoint.protocol, json);
}
