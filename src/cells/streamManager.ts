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
import { getModelMaxContextWindow, trimHistory, type ChatMessage } from '../core/contextWindow';

/** Shared streaming context passed by the caller */
export interface StreamContext {
    view: vscode.WebviewView;
    abortController: AbortController;
    /** Accumulated full response text (updated in-place for legacy methods) */
    lastBotResponse: { text: string };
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
    tabId?: string
): Promise<void> {
    const { view, abortController, lastBotResponse } = ctx;
    const streamUrl = `${connectorUrl}/llm/stream`;
    const sessionName = vscode.workspace.workspaceFolders?.[0]?.name || 'default';

    const response = await fetch(streamUrl, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
            'X-Client-Id': getClientId(),
            'X-Client-Token': getClientToken()
        },
        body: JSON.stringify({
            prompt: fullPrompt,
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
    const emitter = createThinkingEmitter(view, targetModel, tabId);
    let buffer = '';

    while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed || !trimmed.startsWith('data: ')) continue;
            const raw = trimmed.slice(6);
            if (raw === '[DONE]') break;

            try {
                const json = JSON.parse(raw);
                const delta = json?.choices?.[0]?.delta;
                let token = '';
                let isReasoning = false;
                if (delta?.content !== undefined && delta?.content !== null) {
                    token = String(delta.content);
                } else if (delta?.reasoning_content) {
                    token = String(delta.reasoning_content);
                    isReasoning = true;
                } else if (json?.text !== undefined) {
                    token = String(json.text);
                }

                if (token) emitter.push(token, isReasoning);
            } catch {
                /* skip malformed SSE chunks */
            }
        }
    }

    // Wave 015: historial/diff solo con la respuesta visible
    lastBotResponse.text = emitter.finish().answer;
}

// ─── Ollama /api/generate (legacy, streaming response field) ──────────────────

export async function streamFromOllamaLegacy(
    ctx: StreamContext,
    ollamaUrl: string,
    fullPrompt: string,
    targetModel: string,
    tabId?: string
): Promise<void> {
    const { view, abortController, lastBotResponse } = ctx;
    const url = `${ollamaUrl.replace(/\/$/, '')}/api/generate`;

    const numCtx = Math.min(getModelMaxContextWindow(targetModel), 32768);
    const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            model: targetModel,
            prompt: fullPrompt,
            stream: true,
            keep_alive: '10m',
            options: {
                num_ctx: numCtx,
                num_predict: 8192,
                temperature: 0.7
            }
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

    // Wave 015: historial/diff solo con la respuesta visible
    lastBotResponse.text = emitter.finish().answer;
}

// ─── Ollama /api/chat (structured message history) ────────────────────────────

export async function streamOllamaChat(
    ctx: StreamContext,
    messages: { role: string; content: string }[],
    model: string,
    ollamaUrl: string,
    tabId?: string
): Promise<string> {
    const { view, abortController } = ctx;
    const url = `${ollamaUrl.replace(/\/$/, '')}/api/chat`;

    const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            model,
            messages,
            stream: true,
            keep_alive: '10m',
            options: {
                num_ctx: Math.min(getModelMaxContextWindow(model), 32768),
                num_predict: 8192,
                temperature: 0.7
            }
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

    // Wave 015: el loop del agente recibe SOLO la respuesta visible; el
    // razonamiento ya se mostró en el chat como bloque colapsable.
    return emitter.finish().answer;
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

    let cleanUrl = baseUrl.trim().replace(/\/$/, '');
    if (!cleanUrl.endsWith('/chat/completions')) {
        if (cleanUrl.endsWith('/v1')) cleanUrl = `${cleanUrl}/chat/completions`;
        else cleanUrl = `${cleanUrl}/v1/chat/completions`;
    }

    const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream'
    };
    if (apiKey && apiKey.trim()) {
        headers['Authorization'] = `Bearer ${apiKey.trim()}`;
    }
    let safePrompt = fullPrompt;
    // Truncado dinámico según la ventana REAL del modelo (antes: tope plano de
    // 100k chars ≈ 30k tokens — la causa de que "el contexto se pierda rápido"
    // en modelos grandes tipo NIM 550B con ventana de 128k).
    const maxCtx = getModelMaxContextWindow(model);
    const charBudget = Math.max(100_000, Math.floor((maxCtx - 8_000) * 3.5));
    if (safePrompt.length > charBudget) {
        safePrompt =
            safePrompt.substring(0, charBudget) +
            '\n\n... [Prompt contextual truncado para no exceder la ventana de contexto del modelo]';
    }
    const maxResponseTokens = maxCtx >= 128_000 ? 8192 : 4096;

    // Memoria conversacional: el chat remoto reenvía el historial del tab
    // (antes mandaba un solo mensaje user — amnesia total entre turnos).
    const priorHistory = ctx.getTabHistory ? ctx.getTabHistory(tabId) : [];
    const historyBudget = Math.floor(maxCtx * 0.6);
    const messages = [...trimHistory(priorHistory, historyBudget), { role: 'user', content: safePrompt }];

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
        if (ctx.abortController) {
            ctx.abortController.abort();
        }
    }, timeoutMs);

    try {
        const response = await fetch(cleanUrl, {
            method: 'POST',
            headers,
            body: JSON.stringify({
                model,
                messages,
                stream: true,
                temperature: 0.7,
                max_tokens: maxResponseTokens
            }),
            signal
        });

        if (!response.ok || !response.body) {
            const errText = await response.text().catch(() => response.statusText);
            // Wave 014: NIM 404 "Function not found for account" = el id existe
            // en el catálogo pero la cuenta/API key del usuario no tiene acceso
            // (keys viejas de build.nvidia.com quedan atadas a modelos
            // retirados). Mensaje accionable en vez del 404 crudo.
            if (
                response.status === 404 &&
                errText.includes('Not found for account')
            ) {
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
            throw new Error(`API Remota (${cleanUrl}) respondió HTTP ${response.status}: ${errText}`);
        }
        // NOTA (wave 014): NO se cancela timeoutId aquí — el timer cubre hasta
        // el PRIMER TOKEN. NIM conecta rápido y luego el modelo 550B puede
        // quedarse en cola server-side minutos sin emitir nada; cancelar el
        // timer al conectar dejaba el chat colgado indefinidamente.

        view.webview.postMessage({ type: 'streamStatus', phase: 'connected', isLocal: false, tabId });
        const reader = response.body.getReader();
        const decoder = new TextDecoder('utf-8');
        const emitter = createThinkingEmitter(view, model, tabId);
        let buffer = '';
        let cachedExtractor: ((j: any) => string) | null = null;

        while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';

            for (const line of lines) {
                if (!line || line.startsWith(':')) continue;

                if (line.startsWith('data:')) {
                    const rawData = line.substring(line.indexOf(':') + 1);
                    if (rawData.trim() === '[DONE]') continue;

                    const tokenStr = rawData.startsWith(' ') ? rawData.substring(1) : rawData;
                    if (!tokenStr) continue;

                    try {
                        const json = JSON.parse(tokenStr.trim());
                        let contentToken = '';

                        if (cachedExtractor) {
                            contentToken = cachedExtractor(json);
                        }

                        if (!contentToken) {
                            const choice = json.choices && json.choices[0];
                            const delta = choice?.delta;
                            const msg = choice?.message;

                            if (delta?.content) {
                                cachedExtractor = (j) => j.choices?.[0]?.delta?.content || '';
                                contentToken = delta.content;
                            } else if (delta?.text) {
                                cachedExtractor = (j) => j.choices?.[0]?.delta?.text || '';
                                contentToken = delta.text;
                            } else if (delta?.reasoning_content) {
                                cachedExtractor = (j) => j.choices?.[0]?.delta?.reasoning_content || '';
                                contentToken = delta.reasoning_content;
                            } else if (delta?.reasoning) {
                                cachedExtractor = (j) => j.choices?.[0]?.delta?.reasoning || '';
                                contentToken = delta.reasoning;
                            } else if (choice?.text) {
                                cachedExtractor = (j) => j.choices?.[0]?.text || '';
                                contentToken = choice.text;
                            } else if (msg?.content) {
                                cachedExtractor = (j) => j.choices?.[0]?.message?.content || '';
                                contentToken = msg.content;
                            } else if (msg?.reasoning_content) {
                                cachedExtractor = (j) => j.choices?.[0]?.message?.reasoning_content || '';
                                contentToken = msg.reasoning_content;
                            } else if (json.thinking) {
                                cachedExtractor = (j) => j.thinking || '';
                                contentToken = json.thinking;
                            } else if (json.reasoning_content) {
                                cachedExtractor = (j) => j.reasoning_content || '';
                                contentToken = json.reasoning_content;
                            } else if (json.content) {
                                cachedExtractor = (j) => j.content || '';
                                contentToken = json.content;
                            } else if (json.text) {
                                cachedExtractor = (j) => j.text || '';
                                contentToken = json.text;
                            }
                        }

                        if (contentToken) {
                            if (!firstTokenSeen) {
                                firstTokenSeen = true; // primer token: latido y timer TTFB fuera
                                clearInterval(heartbeatId);
                                clearTimeout(timeoutId);
                            }
                            const choice = json.choices && json.choices[0];
                            const delta = choice?.delta;
                            const msg = choice?.message;
                            const reasoningField =
                                delta?.reasoning_content ||
                                delta?.reasoning ||
                                msg?.reasoning_content ||
                                json?.thinking ||
                                json?.reasoning_content ||
                                '';
                            const contentField =
                                delta?.content ||
                                delta?.text ||
                                choice?.text ||
                                msg?.content ||
                                json?.content ||
                                json?.text ||
                                '';
                            const isReasoning = Boolean(reasoningField) && !contentField;
                            emitter.push(contentToken, isReasoning);
                        }
                    } catch {}
                }
            }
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
        await ctx.maybeAutoTriggerDiff(
            userPrompt || fullPrompt,
            answerText,
            extractedPath,
            includeActiveFile
        );
    } catch (err: any) {
        if (err.name === 'AbortError') {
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
        view.webview.postMessage({
            type: 'streamError',
            model,
            tabId,
            error: `Error de API Remota (${model}): ${err.message}`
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
