/**
 * Giskard Assistant VSCode Extension — Stream backend: backend local
 * Copyright (C) 2025-2026 Giskard Project
 *
 * SSE de /llm/stream y resolución cacheada de la URL de Ollama del backend.
 */

import * as vscode from 'vscode';
import { GiskardResponse, fetchWithTimeout } from '../../core/api';
import {
    fitPromptPreservingQuestion,
    getModelMaxContextWindow,
    streamOutputBudget,
    promptTokenBudget
} from '../../core/contextWindow';
import { parseChatSseData } from '../../core/chatTransport';
import { giskardHeaders } from './http';
import { createThinkingEmitter } from './thinking';
import type { StreamContext } from './types';

// ─── Backend local Backend (SSE via /llm/stream) ────────────────────────────────

export async function streamFromGiskardSys(
    ctx: StreamContext,
    connectorUrl: string,
    fullPrompt: string,
    targetModel: string,
    tabId?: string,
    userPrompt?: string
): Promise<void> {
    const { view, abortController, lastBotResponse } = ctx;
    const streamUrl = `${connectorUrl}/llm/stream`;
    const sessionName = vscode.workspace.workspaceFolders?.[0]?.name || 'default';

    // Presupuesto real por tokens: antes solo los remotos recortaban; el
    // backend backend local podía recibir prompts de 100k+ chars y fallar.
    const maxCtx = getModelMaxContextWindow(targetModel);
    const outputTokens = streamOutputBudget(maxCtx, ctx.overrides?.numPredict);
    let lastFinish: string | undefined;
    const safePrompt = fitPromptPreservingQuestion(
        fullPrompt,
        userPrompt,
        promptTokenBudget(maxCtx, outputTokens)
    );

    const emitter = createThinkingEmitter(view, targetModel, tabId);
    // Wave 053: reader fuera del try para cancelarlo en finally.
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    try {
        const response = await fetch(streamUrl, {
            method: 'POST',
            headers: giskardHeaders(),
            body: JSON.stringify({
                prompt: safePrompt,
                model: targetModel || undefined,
                session_id: sessionName,
                project: sessionName
            }),
            signal: abortController.signal
        });

        if (!response.ok || !response.body) {
            const errText = await response.text().catch(() => response.statusText);
            throw new Error(`Servidor respondió HTTP ${response.status}: ${errText}`);
        }

        view.webview.postMessage({ type: 'streamStatus', phase: 'connected', isLocal: true, tabId });

        reader = response.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';
        let streamDone = false;
        const handleLine = (line: string): void => {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith(':') || !trimmed.startsWith('data:')) return;
            const raw = trimmed.slice(5).trim();
            if (!raw) return;
            if (raw === '[DONE]') {
                streamDone = true;
                return;
            }

            const delta = parseChatSseData('openai', raw);
            if (delta.error) throw new Error(delta.error);
            if (delta.done) {
                streamDone = true;
                return;
            }
            if (delta.finish) {
                // Wave 109b: el chunk final puede traer content + finish_reason;
                // cortar acá descartaba el último texto de la respuesta.
                lastFinish = delta.finish;
            }
            if (delta.content || delta.reasoning) {
                emitter.push(
                    delta.content || delta.reasoning || '',
                    Boolean(delta.reasoning && !delta.content)
                );
                return;
            }

            // Algunos backends emiten tool-calls inline como JSON sin forma
            // OpenAI conocida. No descartarlos: el webview los interpreta.
            try {
                const json = JSON.parse(raw);
                if (!json || typeof json !== 'object' || (!json.choices && !json.type && !json.error)) {
                    emitter.push(raw, false);
                }
            } catch {
                emitter.push(raw, false);
            }
        };

        while (!streamDone) {
            const { done, value } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';

            for (const line of lines) {
                handleLine(line);
                if (streamDone) break;
            }
        }

        if (buffer.trim() && !streamDone) handleLine(buffer);

        // Wave 032: corte por tope de salida — visible, no silencioso.
        if (lastFinish === 'length' || lastFinish === 'max_tokens') {
            view.webview.postMessage({
                type: 'streamToken',
                token: `\n\n⛔ Corte por tope de salida (finish_reason: ${lastFinish}, presupuesto ${outputTokens} tokens) — pedí "continúa" para seguirla.\n`,
                model: targetModel,
                tabId
            });
        }
    } finally {
        // Wave 053: cancelar el reader también en [DONE]/error/abort.
        if (reader) {
            await reader.cancel().catch(() => {
                /* ya cerrado */
            });
        }
        // También en abort/error: el caller conserva la respuesta parcial.
        lastBotResponse.text = emitter.finish().answer;
    }
}

// ─── Ollama /api/generate (legacy, streaming response field) ──────────────────

// ─── Backend local Ollama URL resolution (cached 60s) ───────────────────────────

let _giskardSysOllamaCache: { url: string; value: string | null; at: number } | null = null;

export function clearOllamaCache(): void {
    _giskardSysOllamaCache = null;
}

export async function resolveGiskardSysOllama(connectorUrl: string): Promise<string | null> {
    const now = Date.now();
    const cache = _giskardSysOllamaCache;
    if (cache && cache.url === connectorUrl && now - cache.at < 60_000) {
        return cache.value;
    }
    let result: string | null = null;
    try {
        const res = await fetchWithTimeout(`${connectorUrl}/policy`, {}, 5000);
        if (res && res.ok) {
            type PolicyData = { active_provider?: string; ollama_url?: string };
            const data: GiskardResponse<PolicyData> | null = await res.json().catch(() => null);
            if (data && data.success && data.data) {
                const provider = String(data.data.active_provider || '').toLowerCase();
                const url = String(data.data.ollama_url || '').trim();
                if (provider === 'ollama' && url) {
                    result = url;
                }
            }
        }
    } catch {
        /* sin conectividad con backend local */
    }

    _giskardSysOllamaCache = { url: connectorUrl, value: result, at: now };
    return result;
}
