/**
 * Giskard Assistant VSCode Extension — Stream Manager
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Extracted from chatWebview.ts (v4.2.6 → v4.3.0 decomposition).
 * Handles SSE streaming from all backends: Giskard-Sys, Ollama /api/generate,
 * Ollama /api/chat, and remote provider APIs.
 *
 * Functions are pure of `this` — they receive webview, abort controller, and
 * other dependencies explicitly.
 */

import * as vscode from 'vscode';
import { GiskardResponse, getClientId, getClientToken, fetchWithTimeout } from '../core/api';
import { clearAgentActivity } from './statusBar';
import {
    estimateTokens,
    fitPromptPreservingQuestion,
    getModelMaxContextWindow,
    messagesTokenCost,
    trimHistory,
    type ChatMessage
} from '../core/contextWindow';
import {
    buildChatRequestBody,
    parseChatSseData,
    resolveChatEndpoint
} from '../core/chatTransport';

/** Overrides de hiperparámetros por modelo (Settings → Modelo). */
export interface ModelRuntimeOverrides {
    temperature?: number;
    topP?: number;
    numCtx?: number;
    numPredict?: number;
    think?: boolean;
    thinkBudget?: number;
}

/** Shared streaming context passed by the caller */
export interface StreamContext {
    view: vscode.WebviewView;
    abortController: AbortController;
    /** Accumulated full response text (updated in-place for legacy methods) */
    lastBotResponse: { text: string };
    overrides?: ModelRuntimeOverrides;
}

/** Margen de seguridad de la ventana (tokens de plantilla/SSE). */
function contextSafetyMargin(maxCtx: number): number {
    return Math.min(2048, Math.max(256, Math.floor(maxCtx * 0.05)));
}

/** Presupuesto de salida: nunca se come media ventana en modelos pequeños. */
function outputTokenBudget(maxCtx: number, requested?: number): number {
    const cap = Math.max(256, Math.min(8192, Math.floor(maxCtx * 0.3)));
    const wanted = requested && requested > 0 ? requested : maxCtx >= 64000 ? 8192 : 4096;
    return Math.max(256, Math.min(wanted, cap));
}

/** Tokens disponibles para historial + pregunta, tras reservar la salida. */
function promptTokenBudget(maxCtx: number, outputTokens: number): number {
    return Math.max(512, maxCtx - outputTokens - contextSafetyMargin(maxCtx));
}

/** Headers de giskard-sys: el token solo se envía si está configurado. */
function giskardHeaders(extra: Record<string, string> = {}): Record<string, string> {
    const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        'X-Client-Id': getClientId(),
        ...extra
    };
    const token = getClientToken();
    if (token) headers['X-Client-Token'] = token;
    return headers;
}

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

function abortError(): Error {
    const err = new Error('Aborted');
    err.name = 'AbortError';
    return err;
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(abortError());
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            reject(abortError());
        };
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}

/** Reintenta 429/5xx respetando Retry-After y la cancelación del usuario. */
async function fetchWithRetry(url: string, init: RequestInit, retries = 2): Promise<Response> {
    const signal = init.signal as AbortSignal | undefined;
    for (let attempt = 0; ; attempt++) {
        let response: Response;
        try {
            response = await fetch(url, init);
        } catch (err) {
            if (signal?.aborted || attempt >= retries) throw err;
            await sleepWithSignal((attempt + 1) * 1000, signal);
            continue;
        }
        if (response.ok || !RETRYABLE_STATUS.has(response.status) || attempt >= retries) {
            return response;
        }
        const retryAfter = Number(response.headers.get('retry-after') || 0);
        const waitMs = Math.min(
            15000,
            Math.max(1000, (retryAfter > 0 ? retryAfter : (attempt + 1) * 2) * 1000)
        );
        try {
            await response.body?.cancel();
        } catch {
            /* body ya consumido o sin stream */
        }
        await sleepWithSignal(waitMs, signal);
    }
}

/**
 * Wave 015: separa en origen el razonamiento (reasoning_content / thinking)
 * del texto visible. Los tokens de reasoning se emiten envueltos en
 * `<think>…</think>` y el webview los pinta en un bloque colapsable.
 * `answer` (solo respuesta) es lo que se persiste en historial y se usa para
 * diff/tool-calls — el modelo no debe re-leer su propio monólogo interno.
 */
export function createThinkingEmitter(view: vscode.WebviewView, model: string, tabId?: string) {
    let accumulated = '';
    let answer = '';
    let thinking = '';
    let thinkingOpen = false;

    const post = (text: string) => {
        view.webview.postMessage({ type: 'streamToken', token: text, model, tabId });
    };

    return {
        push(token: string, isReasoning: boolean): void {
            if (!token) return;
            if (isReasoning) {
                if (!thinkingOpen) {
                    thinkingOpen = true;
                    accumulated += '<think>\n';
                    post('<think>\n');
                }
                thinking += token;
                accumulated += token;
                post(token);
                return;
            }
            if (thinkingOpen) {
                thinkingOpen = false;
                accumulated += '\n</think>\n\n';
                post('\n</think>\n\n');
            }
            answer += token;
            accumulated += token;
            post(token);
        },
        /** Cierra el bloque si el stream terminó mientras el modelo razonaba. */
        finish(): { accumulated: string; answer: string; thinking: string } {
            if (thinkingOpen) {
                thinkingOpen = false;
                accumulated += '\n</think>\n';
                post('\n</think>\n');
            }
            return { accumulated, answer, thinking };
        },
        get text(): string {
            return accumulated;
        },
        get answerText(): string {
            return answer;
        }
    };
}

// ─── Giskard-Sys Backend (SSE via /llm/stream) ────────────────────────────────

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
    // backend giskard-sys podía recibir prompts de 100k+ chars y fallar.
    const maxCtx = getModelMaxContextWindow(targetModel);
    const outputTokens = outputTokenBudget(maxCtx, ctx.overrides?.numPredict);
    const safePrompt = fitPromptPreservingQuestion(
        fullPrompt,
        userPrompt,
        promptTokenBudget(maxCtx, outputTokens)
    );

    const emitter = createThinkingEmitter(view, targetModel, tabId);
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

        const reader = response.body.getReader();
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
            if (delta.content || delta.reasoning) {
                emitter.push(delta.content || delta.reasoning || '', Boolean(delta.reasoning && !delta.content));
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
    } finally {
        // También en abort/error: el caller conserva la respuesta parcial.
        lastBotResponse.text = emitter.finish().answer;
    }
}

// ─── Ollama /api/generate (legacy, streaming response field) ──────────────────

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
    const numPredict = outputTokenBudget(maxCtx, ctx.overrides?.numPredict);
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
    } finally {
        // Wave 015: historial/diff solo con la respuesta visible
        lastBotResponse.text = emitter.finish().answer;
    }
}

// ─── Ollama /api/chat (structured message history) ────────────────────────────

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
    const numPredict = outputTokenBudget(maxCtx, ctx.overrides?.numPredict);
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
    } finally {
        // Wave 015: el loop del agente recibe SOLO la respuesta visible; el
        // razonamiento ya se mostró en el chat como bloque colapsable.
        lastBotResponse.text = emitter.finish().answer;
    }

    return lastBotResponse.text;
}

// ─── Remote Provider API (OpenAI-compatible SSE) ──────────────────────────────

/** Contexto extendido para el streaming remoto (callback de diff + estado del host) */
export interface RemoteStreamContext {
    view: vscode.WebviewView;
    abortController: AbortController;
    lastBotResponse: { text: string };
    maybeAutoTriggerDiff(
        userPrompt: string,
        reply: string,
        extractedPath?: string,
        includeActiveFile?: boolean
    ): Promise<void>;
    clearAbort(): void;
    /** Tag de la conexión (anthropic, gemini, openai, openrouter…) para elegir el contrato. */
    connectionTag?: string;
    /** Hiperparámetros guardados en Settings → Modelo. */
    overrides?: ModelRuntimeOverrides;
    /** Historial del tab (para memoria conversacional del chat remoto) */
    getTabHistory?(tabId?: string): ChatMessage[];
    saveTabHistory?(tabId: string | undefined, user: string, assistant: string): void;
    /** Wave 014: el modelo existe en el catálogo pero la cuenta no tiene acceso — el host lo quita del picker */
    onModelUnavailable?(model: string, reason: string): void;
}

export async function streamFromRemoteApi(
    ctx: RemoteStreamContext,
    baseUrl: string,
    apiKey: string,
    model: string,
    fullPrompt: string,
    userPrompt?: string,
    extractedPath?: string,
    includeActiveFile?: boolean,
    tabId?: string
): Promise<void> {
    const view = ctx.view;
    if (!view) return;

    const signal = ctx.abortController.signal;
    const endpoint = resolveChatEndpoint(baseUrl, apiKey, ctx.connectionTag);

    // Presupuesto por TOKENS (no chars): reserva la salida y reparte el resto
    // entre historial y pregunta actual. Antes los modelos de 4k fallaban y el
    // truncado por chars cortaba justo la pregunta del usuario.
    const maxCtx = getModelMaxContextWindow(model);
    const maxResponseTokens = outputTokenBudget(maxCtx, ctx.overrides?.numPredict);
    const promptBudget = promptTokenBudget(maxCtx, maxResponseTokens);

    // Memoria conversacional: el chat remoto reenvía el historial del tab
    // (antes mandaba un solo mensaje user — amnesia total entre turnos).
    const priorHistory = ctx.getTabHistory ? ctx.getTabHistory(tabId) : [];
    let history = trimHistory(priorHistory, Math.floor(promptBudget * 0.55));
    const questionTokens = estimateTokens(fullPrompt);
    if (messagesTokenCost(history) + questionTokens > promptBudget) {
        // La pregunta actual manda: si no cabe con historial, se recorta el
        // historial (empezando por los turnos más viejos) antes que la pregunta.
        const roomForHistory = Math.max(
            0,
            promptBudget - Math.min(questionTokens, Math.floor(promptBudget * 0.8))
        );
        history = roomForHistory > 128 ? trimHistory(priorHistory, roomForHistory) : [];
        if (messagesTokenCost(history) > roomForHistory) history = [];
    }
    const availableForPrompt = Math.max(128, promptBudget - messagesTokenCost(history));
    const safePrompt = fitPromptPreservingQuestion(fullPrompt, userPrompt, availableForPrompt);
    const messages: ChatMessage[] = [...history, { role: 'user', content: safePrompt }];

    const body = buildChatRequestBody({
        protocol: endpoint.protocol,
        model,
        messages,
        stream: true,
        temperature: ctx.overrides?.temperature,
        topP: ctx.overrides?.topP,
        maxTokens: maxResponseTokens,
        thinking: ctx.overrides?.think,
        thinkingBudget: ctx.overrides?.thinkBudget,
        baseUrl,
        directOpenAi: endpoint.directOpenAi
    });

    // Larger models (550B+) need more time to queue and start streaming on free tier
    const modelLower = model.toLowerCase();
    const isLargeModel =
        modelLower.includes('550b') ||
        modelLower.includes('405b') ||
        modelLower.includes('671b') ||
        modelLower.includes('ultra') ||
        modelLower.includes('235b') ||
        modelLower.includes('200b');
    const timeoutMs = isLargeModel ? 300000 : 90000;

    // Wave 014: el timeout solo cubre el TIME-TO-FIRST-TOKEN (se cancela al
    // conectar). Para que la espera de cola no parezca cuelgue, latido visible
    // cada 15s hasta el primer token.
    const queueStartedAt = Date.now();
    let firstTokenSeen = false;
    let timedOut = false;
    const heartbeatId = setInterval(() => {
        if (firstTokenSeen || !ctx.abortController) return;
        const elapsed = Math.round((Date.now() - queueStartedAt) / 1000);
        view.webview.postMessage({
            type: 'streamStatus',
            phase: 'connecting',
            provider: `${model} — en cola del proveedor… ${elapsed}s${isLargeModel ? ' (los modelos 550B+ en free tier tardan en arrancar)' : ''}`,
            isLocal: false,
            model,
            tabId
        });
    }, 15000);

    const timeoutId = setTimeout(() => {
        timedOut = true;
        ctx.abortController.abort();
    }, timeoutMs);

    let emitter: ReturnType<typeof createThinkingEmitter> | null = null;

    try {
        const response = await fetchWithRetry(
            endpoint.url,
            {
                method: 'POST',
                headers: endpoint.headers,
                body: JSON.stringify(body),
                signal
            },
            2
        );

        if (!response.ok || !response.body) {
            let errText = await response.text().catch(() => response.statusText);
            // Anthropic/OpenAI devuelven {error:{message}}; mostrar solo el mensaje.
            try {
                const parsed = JSON.parse(errText);
                errText =
                    parsed?.error?.message ||
                    parsed?.message ||
                    parsed?.error?.type ||
                    errText;
            } catch {
                /* texto plano */
            }
            // Wave 014: NIM 404 "Function not found for account" = el id existe
            // en el catálogo pero la cuenta/API key del usuario no tiene acceso
            // (keys viejas de build.nvidia.com quedan atadas a modelos
            // retirados). Mensaje accionable en vez del 404 crudo.
            if (response.status === 404 && String(errText).includes('Not found for account')) {
                // Auto-sanado (wave 014): el catálogo público lo lista, pero la
                // cuenta no puede invocarlo — quitarlo del picker para que el
                // árbol deje de ofrecerlo como "disponible".
                ctx.onModelUnavailable?.(
                    model,
                    'NIM 404: función no disponible para la cuenta del API key actual'
                );
                throw new Error(
                    `El modelo '${model}' está en el catálogo público de NIM pero tu API key no puede invocarlo (404 "Function not found for account").\n\n` +
                    `🧹 Lo quité del picker para que no vuelva a aparecer como disponible.\n` +
                    `💡 Genera una API Key nueva en build.nvidia.com (las keys viejas quedan limitadas a modelos ya retirados) y actívala en Settings ⚙️ — luego re-habilita el modelo desde el árbol. ` +
                    `O elige otro (ej. nvidia/nemotron-3-super-120b-a12b).`
                );
            }
            throw new Error(`API Remota (${endpoint.url}) respondió HTTP ${response.status}: ${errText}`);
        }
        // NOTA (wave 014): NO se cancela timeoutId aquí — el timer cubre hasta
        // el PRIMER TOKEN. NIM conecta rápido y luego el modelo 550B puede
        // quedarse en cola server-side minutos sin emitir nada; cancelar el
        // timer al conectar dejaba el chat colgado indefinidamente.

        view.webview.postMessage({ type: 'streamStatus', phase: 'connected', isLocal: false, tabId });
        const reader = response.body.getReader();
        const decoder = new TextDecoder('utf-8');
        emitter = createThinkingEmitter(view, model, tabId);
        let buffer = '';
        let streamDone = false;

        const handleData = (rawData: string): void => {
            const delta = parseChatSseData(endpoint.protocol, rawData);
            if (delta.error) throw new Error(delta.error);
            if (delta.done) {
                streamDone = true;
                return;
            }
            if (!delta.content && !delta.reasoning) return;

            if (!firstTokenSeen) {
                firstTokenSeen = true; // primer token: latido y timer TTFB fuera
                clearInterval(heartbeatId);
                clearTimeout(timeoutId);
            }
            // Razonamiento y contenido pueden venir en el mismo chunk.
            if (delta.reasoning) emitter!.push(delta.reasoning, true);
            if (delta.content) emitter!.push(delta.content, false);
        };

        while (!streamDone) {
            const { done, value } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';

            for (const line of lines) {
                if (!line || line.startsWith(':') || !line.startsWith('data:')) continue;
                handleData(line.slice(5).trim());
                if (streamDone) break;
            }
        }
        if (buffer.trim() && !streamDone && buffer.trim().startsWith('data:')) {
            handleData(buffer.trim().slice(5).trim());
        }

        // Wave 015: cierra el bloque de razonamiento (si quedó abierto) y usa
        // SOLO la respuesta visible para historial, diff y lastBotResponse.
        const answerText = emitter.finish().answer;

        if (!answerText.trim()) {
            // Guard de muerte silenciosa (wave 013): stream vacío sin HTTP error
            // es una caída del proveedor; antes terminaba en streamComplete con
            // burbuja en blanco y el usuario veía "el modelo no dice nada".
            clearAgentActivity();
            view.webview.postMessage({
                type: 'streamError',
                model,
                tabId,
                error:
                    `⚠️ ${model} respondió con un flujo vacío (0 tokens).\n\n` +
                    `💡 Puede ser una caída temporal del proveedor o contexto agotado por el tamaño del prompt. Reintenta; si persiste revisa la API Key y la conectividad en Settings ⚙️.`
            });
            return;
        }

        ctx.lastBotResponse.text = answerText;
        ctx.saveTabHistory?.(tabId, userPrompt || fullPrompt, answerText);
        clearAgentActivity();
        view.webview.postMessage({ type: 'streamComplete', model, tabId });
        await ctx
            .maybeAutoTriggerDiff(userPrompt || fullPrompt, answerText, extractedPath, includeActiveFile)
            .catch(() => {
                /* best-effort: un fallo del diff no debe marcar el stream como error */
            });
    } catch (err: any) {
        const partial = emitter ? emitter.finish().answer : ctx.lastBotResponse.text || '';
        ctx.lastBotResponse.text = partial;

        if (err?.name === 'AbortError') {
            if (timedOut) {
                const waited = Math.round(timeoutMs / 1000);
                view.webview.postMessage({
                    type: 'streamError',
                    model,
                    tabId,
                    error:
                        `⚠️ Timeout esperando el primer token (${waited}s) de '${model}'.\n\n` +
                        `💡 La cola de modelos grandes (550B+) en free tier puede tardar más de la cuenta — reintenta, o usa un modelo más pequeño. Si persiste, verifica tu API Key en Settings ⚙️.`
                });
                return;
            }

            // Cancelación del usuario: NO es un error. Se conserva la respuesta
            // parcial (si la hubo) y se avisa al webview para cerrar el spinner.
            if (partial.trim()) {
                ctx.saveTabHistory?.(tabId, userPrompt || fullPrompt, partial);
            }
            clearAgentActivity();
            view.webview.postMessage({
                type: 'streamAborted',
                model,
                tabId,
                partial: partial.trim() ? partial : undefined
            });
            return;
        }

        view.webview.postMessage({
            type: 'streamError',
            model,
            tabId,
            error: `Error de API Remota (${model}): ${err?.message || err}`
        });
    } finally {
        clearInterval(heartbeatId); // sin latido colgado tras terminar/abortar
        clearTimeout(timeoutId);
        ctx.clearAbort();
    }
}

// ─── Giskard-Sys Ollama URL resolution (cached 60s) ───────────────────────────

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
        /* sin conectividad con giskard-sys */
    }

    _giskardSysOllamaCache = { url: connectorUrl, value: result, at: now };
    return result;
}
