/**
 * Giskard Assistant VSCode Extension — Stream backend: Ollama
 * Copyright (C) 2025-2026 Giskard Project
 *
 * /api/generate (legacy) y /api/chat (historial estructurado).
 */

import {
    fitPromptPreservingQuestion,
    getModelMaxContextWindow,
    promptTokenBudget,
    streamOutputBudget
} from '../../core/contextWindow';
import { createThinkingEmitter } from './thinking';
import type { StreamContext } from './types';

export async function streamFromOllamaLegacy(
    ctx: StreamContext,
    ollamaUrl: string,
    fullPrompt: string,
    targetModel: string,
    tabId?: string,
    userPrompt?: string
): Promise<void> {
    const { view, abortController, lastBotResponse } = ctx;
    const url = `${ollamaUrl.replace(/\/$/, '')}/api/generate`;

    const maxCtx = Math.min(ctx.overrides?.numCtx || getModelMaxContextWindow(targetModel), 32768);
    const numPredict = streamOutputBudget(maxCtx, ctx.overrides?.numPredict);
    const temperature = ctx.overrides?.temperature ?? 0.7;
    const topP = ctx.overrides?.topP;
    const options: Record<string, unknown> = {
        num_ctx: maxCtx,
        num_predict: numPredict,
        temperature
    };
    if (topP !== undefined) options.top_p = topP;

    const safePrompt = fitPromptPreservingQuestion(
        fullPrompt,
        userPrompt,
        promptTokenBudget(maxCtx, numPredict)
    );

    const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            model: targetModel,
            prompt: safePrompt,
            stream: true,
            keep_alive: '10m',
            ...(ctx.overrides?.think ? { think: true } : {}),
            options
        }),
        signal: abortController.signal
    });

    if (!response.ok || !response.body) {
        throw new Error(`Ollama local respondió HTTP ${response.status}`);
    }

    view.webview.postMessage({ type: 'streamStatus', phase: 'connected', isLocal: true, tabId });

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    const emitter = createThinkingEmitter(view, targetModel, tabId);
    let buffer = '';
    // Wave 032: Ollama cierra con done_reason='length' cuando num_predict
    // amputó la respuesta — avisarlo en la burbuja, no dejarlo mudo.
    let sawLengthCut = false;

    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';

            for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed) continue;
                try {
                    const json = JSON.parse(trimmed);
                    if (json.done && json.done_reason === 'length') sawLengthCut = true;
                    let token = '';
                    let isReasoning = false;
                    if (json.response !== undefined) {
                        token = json.response;
                    } else if (json.message?.content) {
                        token = json.message.content;
                    } else if (json.thinking) {
                        token = json.thinking;
                        isReasoning = true;
                    } else if (json.message?.reasoning_content) {
                        token = json.message.reasoning_content;
                        isReasoning = true;
                    }

                    if (token) emitter.push(token, isReasoning);
                } catch {
                    /* skip malformed lines */
                }
            }
        }
        if (sawLengthCut) {
            view.webview.postMessage({
                type: 'streamToken',
                token: `\n\n⛔ Ollama cortó por num_predict (${numPredict} tokens) — la respuesta quedó incompleta; pedí "continúa".\n`,
                model: targetModel,
                tabId
            });
        }
    } finally {
        // Wave 053: cancelar el reader también en [done]/error/abort.
        await reader.cancel().catch(() => {
            /* ya cerrado */
        });
        // Wave 015: historial/diff solo con la respuesta visible
        lastBotResponse.text = emitter.finish().answer;
    }
}

// ─── Ollama /api/chat (structured message history) ────────────────────────────

/** Wave 132: ¿este turno pide tools (loop)? → el body pide format json. */
export function ollamaWantsJson(messages: { role: string; content: string }[]): boolean {
    return messages.some((m) => m.role === 'system' && m.content.includes('TOOL EXECUTION'));
}

export async function streamOllamaChat(
    ctx: StreamContext,
    messages: { role: string; content: string }[],
    model: string,
    ollamaUrl: string,
    tabId?: string
): Promise<string> {
    const { view, abortController, lastBotResponse } = ctx;
    const url = `${ollamaUrl.replace(/\/$/, '')}/api/chat`;

    const maxCtx = Math.min(ctx.overrides?.numCtx || getModelMaxContextWindow(model), 32768);
    const numPredict = streamOutputBudget(maxCtx, ctx.overrides?.numPredict);
    const temperature = ctx.overrides?.temperature ?? 0.7;
    const topP = ctx.overrides?.topP;
    const options: Record<string, unknown> = {
        num_ctx: maxCtx,
        num_predict: numPredict,
        temperature
    };
    if (topP !== undefined) options.top_p = topP;

    const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            model,
            messages,
            stream: true,
            keep_alive: '10m',
            // Wave 132: loop agéntico → JSON FORZADO por gramática (el sampler
            // no puede emitir nada inválido; adiós los parses de rescate).
            ...(ollamaWantsJson(messages) ? { format: 'json' } : {}),
            ...(ctx.overrides?.think ? { think: true } : {}),
            options
        }),
        signal: abortController.signal
    });

    if (!response.ok || !response.body) {
        throw new Error(`Ollama /api/chat respondió HTTP ${response.status}`);
    }

    view.webview.postMessage({ type: 'streamStatus', phase: 'connected', isLocal: true, tabId });

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    const emitter = createThinkingEmitter(view, model, tabId);
    let buffer = '';
    let sawLengthCut = false;

    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';

            for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed) continue;
                try {
                    const json = JSON.parse(trimmed);
                    if (json.done && json.done_reason === 'length') sawLengthCut = true;
                    let token = '';
                    let isReasoning = false;
                    if (json.message && json.message.content) token = json.message.content;
                    else if (json.message && json.message.reasoning_content) {
                        token = json.message.reasoning_content;
                        isReasoning = true;
                    } else if (json.thinking) {
                        token = json.thinking;
                        isReasoning = true;
                    }

                    if (token) emitter.push(token, isReasoning);
                } catch {
                    /* skip */
                }
            }
        }
        if (sawLengthCut) {
            view.webview.postMessage({
                type: 'streamToken',
                token: `\n\n⛔ Ollama cortó por num_predict (${numPredict} tokens) — la respuesta quedó incompleta; pedí "continúa".\n`,
                model,
                tabId
            });
        }
    } finally {
        // Wave 053: cancelar el reader también en [done]/error/abort.
        await reader.cancel().catch(() => {
            /* ya cerrado */
        });
        // Wave 015: el loop del agente recibe SOLO la respuesta visible; el
        // razonamiento ya se mostró en el chat como bloque colapsable.
        lastBotResponse.text = emitter.finish().answer;
    }

    return lastBotResponse.text;
}
