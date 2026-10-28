/**
 * Giskard Assistant VSCode Extension — Stream backend: APIs remotas
 * Copyright (C) 2025-2026 Giskard Project
 *
 * OpenAI-compatible, Anthropic Messages y Gemini OpenAI-compat mediante el
 * transporte compartido de core/chatTransport.ts.
 */

import {
    estimateTokens,
    fitPromptPreservingQuestion,
    getModelMaxContextWindow,
    messagesTokenCost,
    outputTokenBudget,
    promptTokenBudget,
    trimHistory,
    type ChatMessage
} from '../../core/contextWindow';
import {
    buildChatRequestBody,
    parseChatSseData,
    resolveChatEndpoint
} from '../../core/chatTransport';
import { clearAgentActivity } from '../statusBar';
import { fetchWithRetry } from './http';
import { createThinkingEmitter } from './thinking';
import type { RemoteStreamContext } from './types';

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

