/**
 * Giskard Assistant VSCode Extension — Transporte multi-proveedor
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Un solo lugar para resolver endpoint, headers, body y parseo SSE de los
 * contratos que usa el chat:
 *   - OpenAI-compatible (OpenAI, DeepSeek, Kimi, Qwen, NIM, OpenRouter, Ollama /v1)
 *   - Gemini OpenAI-compat (generativelanguage.googleapis.com)
 *   - Anthropic Messages API (api.anthropic.com)
 *
 * Sin dependencias de `vscode` para poder testearse con node:test.
 */

import type { ChatMessage } from './contextWindow';
import { nativeToolCallFragments, type NativeToolCallFragment } from './nativeToolCalls';

export type ChatProtocol = 'openai' | 'anthropic' | 'gemini-openai';

export interface ChatEndpoint {
    protocol: ChatProtocol;
    url: string;
    headers: Record<string, string>;
    /** API oficial de OpenAI: usa max_completion_tokens y omite temperature en reasoning. */
    directOpenAi: boolean;
}

export interface ChatRequestOptions {
    protocol: ChatProtocol;
    model: string;
    messages: ChatMessage[];
    stream?: boolean;
    temperature?: number;
    topP?: number;
    maxTokens?: number;
    thinking?: boolean;
    thinkingBudget?: number;
    baseUrl?: string;
    directOpenAi?: boolean;
}

export interface ChatDelta {
    content?: string;
    reasoning?: string;
    done?: boolean;
    error?: string;
    /** finish_reason / stop_reason del proveedor ('length'/'max_tokens' = tope de salida). */
    finish?: string;
    /** Wave 134: tool calls nativas del proveedor (`delta.tool_calls`). */
    toolCalls?: NativeToolCallFragment[];
}

export interface ModelsEndpoint {
    url: string;
    headers: Record<string, string>;
}

function trimBase(baseUrl: string): string {
    return (baseUrl || '').trim().replace(/\/+$/, '');
}

/** Versión del cliente para el User-Agent que pide OpenCode. */
const CLIENT_VERSION = '0.9.0';
let openCodeFallbackSession = '';

/**
 * Sesión estable para `x-opencode-session`. Con tab/conversación usa ese id;
 * sin él, un id por proceso (estable, no cambia entre turnos).
 */
export function openCodeSessionId(explicit?: string): string {
    const id = String(explicit || '').trim();
    if (id) return `giskard-${id}`;
    if (!openCodeFallbackSession) {
        openCodeFallbackSession = `giskard-${Date.now().toString(36)}-${Math.random()
            .toString(36)
            .slice(2, 10)}`;
    }
    return openCodeFallbackSession;
}

function hostOf(url: string): string {
    try {
        return new URL(url).hostname.toLowerCase();
    } catch {
        return '';
    }
}

export function isAnthropicBase(baseUrl: string, tag?: string): boolean {
    const cleanTag = (tag || '').toLowerCase();
    return (
        cleanTag.includes('anthropic') ||
        cleanTag.includes('claude') ||
        hostOf(baseUrl).includes('anthropic.com')
    );
}

export function isGeminiBase(baseUrl: string, tag?: string): boolean {
    const cleanTag = (tag || '').toLowerCase();
    return (
        cleanTag.includes('gemini') ||
        cleanTag.includes('google') ||
        hostOf(baseUrl).includes('generativelanguage.googleapis.com')
    );
}

/** Resuelve el endpoint de chat correcto sin depender de que el usuario escriba /v1. */
export function resolveChatEndpoint(
    baseUrl: string,
    apiKey: string,
    tag?: string,
    sessionId?: string
): ChatEndpoint {
    const base = trimBase(baseUrl);
    const key = (apiKey || '').trim();
    const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream'
    };

    // Wave 105: OpenCode (Console y Go) pide identificar al cliente con su
    // propio User-Agent y una sesión estable por conversación
    // (x-opencode-session) para routing y prompt caching.
    const host = hostOf(base);
    if (host === 'opencode.ai' || host.endsWith('.opencode.ai')) {
        headers['User-Agent'] = `giskard-assistant/${CLIENT_VERSION}`;
        headers['x-opencode-session'] = openCodeSessionId(sessionId);
    }

    if (isAnthropicBase(base, tag)) {
        let url = base;
        if (!url.endsWith('/messages')) {
            url = url.endsWith('/v1') ? `${url}/messages` : `${url}/v1/messages`;
        }
        if (key) headers['x-api-key'] = key;
        headers['anthropic-version'] = '2023-06-01';
        return { protocol: 'anthropic', url, headers, directOpenAi: false };
    }

    if (isGeminiBase(base, tag)) {
        let url = base;
        if (url.endsWith('/chat/completions')) {
            // ya viene completa
        } else if (url.endsWith('/v1beta/openai')) {
            url = `${url}/chat/completions`;
        } else if (url.endsWith('/v1beta')) {
            url = `${url}/openai/chat/completions`;
        } else if (url.endsWith('/v1')) {
            url = `${url}/chat/completions`;
        } else {
            url = `${url}/v1beta/openai/chat/completions`;
        }
        if (key) headers['Authorization'] = `Bearer ${key}`;
        return { protocol: 'gemini-openai', url, headers, directOpenAi: false };
    }

    let url = base;
    if (!url.endsWith('/chat/completions')) {
        url = url.endsWith('/v1') ? `${url}/chat/completions` : `${url}/v1/chat/completions`;
    }
    if (key) headers['Authorization'] = `Bearer ${key}`;
    return {
        protocol: 'openai',
        url,
        headers,
        directOpenAi: hostOf(base) === 'api.openai.com'
    };
}

/** Endpoint de listado de modelos para cada contrato. */
export function resolveModelsEndpoint(
    baseUrl: string,
    tag: string | undefined,
    apiKey: string
): ModelsEndpoint {
    const base = trimBase(baseUrl);
    const key = (apiKey || '').trim();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };

    if (isAnthropicBase(base, tag)) {
        const clean = base.endsWith('/messages') ? base.slice(0, -'/messages'.length) : base;
        const url = clean.endsWith('/models')
            ? clean
            : clean.endsWith('/v1')
              ? `${clean}/models`
              : `${clean}/v1/models`;
        if (key) headers['x-api-key'] = key;
        headers['anthropic-version'] = '2023-06-01';
        return { url, headers };
    }

    if (isGeminiBase(base, tag)) {
        const native = base
            .replace(/\/openai\/chat\/completions$/, '')
            .replace(/\/openai$/, '')
            .replace(/\/chat\/completions$/, '');
        const url = `${native}/models?key=${encodeURIComponent(key)}`;
        return { url, headers };
    }

    let url = base;
    if (!url.endsWith('/models')) {
        url = url.endsWith('/v1') ? `${url}/models` : `${url}/v1/models`;
    }
    if (key) headers['Authorization'] = `Bearer ${key}`;
    return { url, headers };
}

/** Modelos de razonamiento de OpenAI (o-series / gpt-5+): no aceptan temperature. */
export function isReasoningModel(model: string): boolean {
    const clean = (model || '').toLowerCase();
    return /(^|[/:])o[1-9]($|[-:.])/.test(clean) || /gpt-5/.test(clean) || /gpt-6/.test(clean);
}

function asText(value: unknown): string {
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) {
        return value
            .map((part) => {
                if (typeof part === 'string') return part;
                if (part && typeof part === 'object') {
                    const p = part as { text?: unknown; content?: unknown };
                    return asText(p.text) || asText(p.content);
                }
                return '';
            })
            .join('');
    }
    if (value && typeof value === 'object') {
        const v = value as { text?: unknown };
        return asText(v.text);
    }
    return '';
}

function reasoningDetailsText(value: unknown): string {
    if (!Array.isArray(value)) return '';
    return value
        .map((item) => {
            if (!item || typeof item !== 'object') return '';
            const d = item as { text?: unknown; summary?: unknown; content?: unknown };
            return asText(d.text) || asText(d.summary) || asText(d.content);
        })
        .join('');
}

/** Normaliza turnos para Anthropic: solo user/assistant, alternados y empezando por user. */
function anthropicTurns(messages: ChatMessage[]): Array<{ role: 'user' | 'assistant'; content: string }> {
    const out: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    for (const message of messages) {
        if (message.role !== 'user' && message.role !== 'assistant') continue;
        const last = out[out.length - 1];
        if (last && last.role === message.role) {
            last.content += `\n\n${message.content}`;
        } else {
            out.push({ role: message.role, content: message.content });
        }
    }
    if (out.length === 0) out.push({ role: 'user', content: '' });
    if (out[0].role !== 'user') out.unshift({ role: 'user', content: '(continuación)' });
    return out;
}

/** Body correcto por contrato. No incluye opciones que el proveedor rechaza. */
export function buildChatRequestBody(opts: ChatRequestOptions): Record<string, unknown> {
    const maxTokens = Math.max(1, Math.floor(opts.maxTokens || 4096));
    const thinking = Boolean(opts.thinking);

    if (opts.protocol === 'anthropic') {
        const system = opts.messages
            .filter((m) => m.role === 'system')
            .map((m) => m.content)
            .join('\n\n');
        const body: Record<string, unknown> = {
            model: opts.model,
            messages: anthropicTurns(opts.messages),
            max_tokens: maxTokens,
            stream: Boolean(opts.stream)
        };
        if (system) body.system = system;
        if (thinking) {
            const budget = Math.min(
                Math.max(1024, opts.thinkingBudget || 2048),
                Math.max(1024, maxTokens - 1)
            );
            body.thinking = { type: 'enabled', budget_tokens: budget };
            // Anthropic exige temperature=1 con extended thinking.
            body.temperature = 1;
        } else {
            if (opts.temperature !== undefined) body.temperature = opts.temperature;
            if (opts.topP !== undefined) body.top_p = opts.topP;
        }
        return body;
    }

    const body: Record<string, unknown> = {
        model: opts.model,
        messages: opts.messages.map((m) => ({ role: m.role, content: m.content })),
        stream: Boolean(opts.stream)
    };

    const reasoningModel = opts.directOpenAi && isReasoningModel(opts.model);
    if (reasoningModel) {
        body.max_completion_tokens = maxTokens;
    } else {
        body.max_tokens = maxTokens;
    }

    if (!reasoningModel) {
        if (opts.temperature !== undefined) body.temperature = opts.temperature;
        if (opts.topP !== undefined) body.top_p = opts.topP;
    }

    if (thinking) {
        if (opts.directOpenAi) {
            body.reasoning_effort = 'medium';
        } else if ((opts.baseUrl || '').includes('openrouter.ai')) {
            body.reasoning = {
                enabled: true,
                max_tokens: Math.max(1024, opts.thinkingBudget || 2048)
            };
        }
    }

    return body;
}

/** Parsea una línea `data:` de SSE. Devuelve contenido, razonamiento o error. */
/** Wave 111: bloque de contenido antrópico (text/thinking). */
interface McpContentPartLike {
    type?: string;
    text?: unknown;
    thinking?: unknown;
}

/** Wave 111: shape flojo del evento SSE (openai-compat / anthropic / gemini). */
export interface SseJson {
    error?: { message?: unknown } | string;
    type?: string;
    delta?: {
        stop_reason?: unknown;
        type?: string;
        thinking?: unknown;
        text?: unknown;
        content?: unknown;
        reasoning_content?: unknown;
        reasoning?: unknown;
        reasoning_details?: unknown;
    };
    content_block?: { type?: string; text?: unknown; thinking?: unknown };
    choices?: Array<{
        delta?: {
            content?: unknown;
            reasoning_content?: unknown;
            reasoning?: unknown;
            reasoning_details?: unknown;
            thinking?: unknown;
            tool_calls?: unknown;
        };
        message?: {
            content?: unknown;
            reasoning_content?: unknown;
            reasoning?: unknown;
            reasoning_details?: unknown;
            text?: unknown;
            thinking?: unknown;
            tool_calls?: unknown;
        };
        text?: unknown;
        finish_reason?: unknown;
    }>;
    content?: unknown;
    response?: unknown;
    text?: unknown;
    thinking?: unknown;
    reasoning_content?: unknown;
    reasoning?: unknown;
    finish_reason?: unknown;
}

export function parseChatSseData(protocol: ChatProtocol, rawData: string): ChatDelta {
    const data = (rawData || '').trim();
    if (!data) return {};
    if (data === '[DONE]') return { done: true };

    let json: SseJson;
    try {
        json = JSON.parse(data) as SseJson;
    } catch {
        return {};
    }

    if (protocol !== 'anthropic' && json && json.error) {
        const msgPart = json.error && typeof json.error === 'object' ? json.error.message : json.error;
        return {
            error: String(msgPart ?? '') || 'Proveedor devolvió un error en el stream'
        };
    }

    if (protocol === 'anthropic') {
        if (json.type === 'error') {
            return {
                error:
                    String(typeof json.error === 'object' ? json.error?.message : (json.error ?? '')) ||
                    'Anthropic stream error'
            };
        }
        if (json.type === 'message_stop') return { done: true };
        // Wave 032: el stop_reason del cierre ('max_tokens' = tope de salida).
        if (json.type === 'message_delta') {
            const stop = json.delta?.stop_reason;
            return stop ? { finish: String(stop) } : {};
        }
        if (json.type === 'content_block_delta') {
            const delta = json.delta || {};
            if (delta.type === 'thinking_delta' && delta.thinking) {
                return { reasoning: String(delta.thinking) };
            }
            if (delta.type === 'text_delta' && delta.text) {
                return { content: String(delta.text) };
            }
            if (delta.text) return { content: String(delta.text) };
            if (delta.thinking) return { reasoning: String(delta.thinking) };
        }
        if (json.type === 'content_block_start') {
            const block = json.content_block || {};
            if (block.type === 'text' && block.text) return { content: String(block.text) };
            if (block.type === 'thinking' && block.thinking) {
                return { reasoning: String(block.thinking) };
            }
        }
        return {};
    }

    const choice = json.choices?.[0];
    const delta = choice?.delta || choice?.message || {};
    const content =
        asText(delta.content) ||
        asText(choice?.text) ||
        asText(json.content) ||
        asText(json.response) ||
        asText(json.text);
    const reasoning =
        asText(delta.reasoning_content) ||
        asText(delta.reasoning) ||
        reasoningDetailsText(delta.reasoning_details) ||
        asText(json.thinking) ||
        asText(json.reasoning_content) ||
        asText(json.reasoning);

    const out: ChatDelta = {
        content: content || undefined,
        reasoning: reasoning || undefined
    };
    // Wave 134: canal nativo de function calling. La clave sólo viaja si vino
    // algo (los shape-tests comparan el delta completo).
    const toolCalls = nativeToolCallFragments(delta.tool_calls);
    if (toolCalls.length > 0) out.toolCalls = toolCalls;
    // Wave 032: finish solo cuando el proveedor lo informa (la key no viaja
    // siempre: los shape-tests del transporte quedan sin drift).
    const finishReason = choice?.finish_reason || json.finish_reason;
    if (finishReason) out.finish = String(finishReason);
    return out;
}

/** Parsea una respuesta no-streaming (inline completion / tests). */
export function parseChatCompletionResponse(
    protocol: ChatProtocol,
    json: unknown
): { content: string; reasoning: string } {
    const j = (json ?? {}) as SseJson;
    if (protocol === 'anthropic') {
        const blocks = Array.isArray(j.content) ? (j.content as McpContentPartLike[]) : [];
        return {
            content: blocks
                .filter((b) => b?.type === 'text')
                .map((b) => asText(b?.text))
                .join(''),
            reasoning: blocks
                .filter((b) => b?.type === 'thinking')
                .map((b) => asText(b?.thinking))
                .join('')
        };
    }
    const choice = j.choices?.[0];
    const msg = choice?.message || {};
    return {
        content: asText(msg.content) || asText(choice?.text),
        reasoning:
            asText(msg.reasoning_content) ||
            asText(msg.reasoning) ||
            reasoningDetailsText(msg.reasoning_details)
    };
}
