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
    promptTokenBudget,
    streamOutputBudget,
    trimHistory,
    type ChatMessage
} from '../../core/contextWindow';
import { recordDiag, setDiagnosticsEnabled } from '../../core/chatDiagnostics';
import { buildChatRequestBody, parseChatSseData, resolveChatEndpoint } from '../../core/chatTransport';
import { resolveHistoryKey } from '../../core/chatHistory';
import { appendAppLog } from '../../core/appLog';
import { clearAgentActivity } from '../statusBar';
import { fetchWithRetry } from './http';
import { createThinkingEmitter } from './thinking';
import { outputBudgetFor } from '../../core/modelProfiles';
import type { RemoteStreamContext } from './types';
import { errMsg, isAbortErr } from '../../core/errMsg';

/**
 * Wave 023: en un auto-follow-up el prompt contiene todo el contexto acumulado
 * de tools (puede ocupar decenas de miles de tokens). Guardarlo completo en el
 * historial duplicaría ese contexto en cada turno remoto, así que el historial
 * conserva solo un marcador compacto y la respuesta del modelo.
 */
const AUTO_FOLLOWUP_HISTORY_MARKER =
    '[Continuación automática del turno: contexto de tools omitido del historial]';

function historyUserContent(userPrompt: string, autoFollowUp?: boolean): string {
    return autoFollowUp ? AUTO_FOLLOWUP_HISTORY_MARKER : userPrompt;
}

function abortError(): Error {
    const err = new Error('Aborted');
    err.name = 'AbortError';
    return err;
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
    const endpoint = resolveChatEndpoint(baseUrl, apiKey, ctx.connectionTag, tabId);
    // Wave 105: evidencia en el log de que el header que exige OpenCode Go
    // viaja en la request (si no aparece, el build instalado es viejo).
    if (endpoint.headers['x-opencode-session']) {
        appendAppLog(
            `opencode session=${endpoint.headers['x-opencode-session']} ua=${endpoint.headers['User-Agent']}`
        );
    }

    // Presupuesto por TOKENS (no chars): reserva la salida y reparte el resto
    // entre historial y pregunta actual. Antes los modelos de 4k fallaban y el
    // truncado por chars cortaba justo la pregunta del usuario.
    const maxCtx = getModelMaxContextWindow(model);
    // Wave 032: presupuesto de salida escalado por ventana (el default
    // combinado numPredict=4096 amputaba a media respuesta los reportes de
    // los modelos 128k; el override solo manda si pidió MÁS).
    // Wave 131: reasoner → salida x4 (el thinking consume el presupuesto)
    const maxResponseTokens = streamOutputBudget(
        maxCtx,
        ctx.overrides?.numPredict ?? outputBudgetFor(model, undefined)
    );
    // Wave 036: diagnósticos locales opt-in (TTFB, finish, errores).
    setDiagnosticsEnabled(Boolean(ctx.diagnosticsEnabled));
    recordDiag({
        kind: 'start',
        model,
        provider: ctx.connectionTag || '',
        detail: `ventana=${maxCtx} · salida=${maxResponseTokens} tok`
    });
    appendAppLog(`stream start (${model}) provider=${ctx.connectionTag || 'remote'}`);
    const promptBudget = promptTokenBudget(maxCtx, maxResponseTokens);

    // Memoria conversacional: el chat remoto reenvía el historial del tab
    // (antes mandaba un solo mensaje user — amnesia total entre turnos).
    const priorHistory = ctx.getTabHistory ? ctx.getTabHistory(resolveHistoryKey(ctx.historyKey, tabId)) : [];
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
    // Wave 053: tras el primer token el timeout de TTFB ya no cubre nada.
    // Si el proveedor deja de enviar bytes, el chat quedaba colgado para
    // siempre; este watchdog aborta la lectura y reporta el estancamiento.
    const idleTimeoutMs =
        typeof ctx.idleTimeoutMs === 'number' && ctx.idleTimeoutMs > 0
            ? ctx.idleTimeoutMs
            : isLargeModel
              ? 300000
              : 120000;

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
    // Wave 032: finish_reason del proveedor ('length'/'max_tokens' = corte
    // por tope de salida — el texto se truncó de verdad y hay que decirlo).
    let lastFinish: string | undefined;
    // Wave 053: el reader se declara fuera del try para cancelarlo en finally
    // (antes quedaba vivo tras [DONE], abort o error a mitad de stream).
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    let onAbort: (() => void) | null = null;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let idleTimedOut = false;
    const clearIdleTimer = (): void => {
        if (idleTimer) {
            clearTimeout(idleTimer);
            idleTimer = null;
        }
    };

    try {
        const response = await fetchWithRetry(
            endpoint.url,
            {
                method: 'POST',
                headers: {
                    ...endpoint.headers,
                    ...(ctx.chatId ? { 'X-Chat-Id': ctx.chatId } : {})
                },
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
                const detail =
                    typeof parsed?.detail === 'string'
                        ? parsed.detail
                        : typeof parsed?.error?.detail === 'string'
                          ? parsed.error.detail
                          : '';
                errText =
                    parsed?.error?.message || parsed?.message || detail || parsed?.error?.type || errText;
            } catch {
                /* texto plano */
            }
            // Wave 014/019: 404 "not found for account" = el id existe en el
            // catálogo público pero la cuenta/API key no puede invocarlo (keys
            // viejas de build.nvidia.com quedan atadas a modelos retirados).
            // Detección insensible a mayúsculas y también sobre `detail`, porque
            // NIM no siempre devuelve el mensaje en `error.message`.
            const errorText = String(errText);
            const unavailableForAccount =
                response.status === 404 &&
                (/not found for account/i.test(errorText) ||
                    /function .*not found/i.test(errorText) ||
                    (ctx.connectionTag === 'nvidia' && /not found/i.test(errorText)));
            if (unavailableForAccount) {
                // Auto-sanado persistente (wave 019): el catálogo público lo
                // lista, pero la cuenta no puede invocarlo — bloquearlo para que
                // deje de ofrecerse y no se reintente en cada recarga.
                ctx.onModelUnavailable?.(
                    model,
                    'HTTP 404: el modelo no está disponible para la cuenta/API key actual'
                );
                throw new Error(
                    `El modelo '${model}' no está disponible para la cuenta o la API key actual (HTTP 404 "not found for account").\n\n` +
                        `🧹 Quedó bloqueado: no volverá a aparecer en el picker ni en el árbol, así que no se reintentará por accidente.\n` +
                        `💡 Si el proveedor lo reactiva o generas una API key nueva, ejecuta el comando "Giskard: Reactivar modelos no disponibles" y vuelve a habilitarlo. Mientras tanto, elige otro modelo del catálogo.`
                );
            }
            throw new Error(`API Remota (${endpoint.url}) respondió HTTP ${response.status}: ${errText}`);
        }
        // NOTA (wave 014): NO se cancela timeoutId aquí — el timer cubre hasta
        // el PRIMER TOKEN. NIM conecta rápido y luego el modelo 550B puede
        // quedarse en cola server-side minutos sin emitir nada; cancelar el
        // timer al conectar dejaba el chat colgado indefinidamente.

        view.webview.postMessage({ type: 'streamStatus', phase: 'connected', isLocal: false, tabId });
        reader = response.body.getReader();
        // Wave 062: NIM/proveedores pueden no rechazar un read() pendiente al
        // abortar; cancelamos el reader explícitamente para desbloquearlo.
        onAbort = (): void => {
            if (reader) void reader.cancel().catch(() => undefined);
        };
        signal.addEventListener('abort', onAbort, { once: true });
        const decoder = new TextDecoder('utf-8');
        emitter = createThinkingEmitter(view, model, tabId);
        let buffer = '';
        let streamDone = false;
        const armIdleTimer = (): void => {
            if (streamDone) return;
            clearIdleTimer();
            idleTimer = setTimeout(() => {
                idleTimedOut = true;
                ctx.abortController.abort();
            }, idleTimeoutMs);
        };

        const handleData = (rawData: string): void => {
            const delta = parseChatSseData(endpoint.protocol, rawData);
            if (delta.error) throw new Error(delta.error);
            if (delta.done) {
                streamDone = true;
                clearIdleTimer();
                return;
            }
            if (delta.finish) {
                // Wave 109b: algunos proveedores (NVIDIA NIM) mandan el resto
                // del texto Y finish_reason en el MISMO chunk. No se puede
                // retornar acá: se perdía el content final (tool call cortada
                // a mitad de string). Se registra el finish y el content sigue.
                lastFinish = delta.finish;
            }
            if (!delta.content && !delta.reasoning) return;

            if (!firstTokenSeen) {
                firstTokenSeen = true; // primer token: latido y timer TTFB fuera
                clearInterval(heartbeatId);
                clearTimeout(timeoutId);
                recordDiag({
                    kind: 'firstToken',
                    model,
                    ms: Date.now() - queueStartedAt
                });
                // El TTFB ya no aplica: desde acá vigila la inactividad.
                armIdleTimer();
            }
            // Razonamiento y contenido pueden venir en el mismo chunk.
            if (delta.reasoning) emitter!.push(delta.reasoning, true);
            if (delta.content) emitter!.push(delta.content, false);
        };

        while (!streamDone) {
            if (signal.aborted) throw abortError();
            const { done, value } = await reader.read();
            if (signal.aborted) throw abortError();
            if (done) break;
            // Cualquier chunk (incluido un keepalive `:`) demuestra vida.
            if (firstTokenSeen) armIdleTimer();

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

        // Wave 053: el stream terminó (o el modelo cerró); liberar el reader
        // antes del diff, que puede disparar auto-verify y tardar minutos.
        clearIdleTimer();
        if (reader) {
            await reader.cancel().catch(() => {
                /* ya cerrado */
            });
        }

        // Wave 015: cierra el bloque de razonamiento (si quedó abierto) y usa
        // SOLO la respuesta visible para historial, diff y lastBotResponse.
        const answerText = emitter.finish().answer;
        // Wave 100: auditoría del turno — qué dijo el modelo y si trajo una
        // tool call (sin esto, un turno sin tools era invisible en el log).
        const replyPreview = answerText.replace(/\s+/g, ' ').slice(0, 240);
        const hasTool = /\[TOOL_CALL\]|<tool_call>|"tool"\s*:|"action"\s*:|"name"\s*:/.test(answerText);
        appendAppLog(
            `stream end (${model}): chars=${answerText.length} finish=${lastFinish || 'stop'} tools=${hasTool ? 'yes' : 'no'} reply="${replyPreview}"`
        );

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

        // Wave 032: honestidad del corte. Un finish_reason de tope de salida
        // significa que el modelo NO terminó su respuesta — decirlo en la
        // burbuja (el token entra antes del streamComplete).
        if (lastFinish === 'length' || lastFinish === 'max_tokens') {
            view.webview.postMessage({
                type: 'streamToken',
                token:
                    `\n\n⛔ Corte por tope de salida del proveedor (finish_reason: ${lastFinish}, ` +
                    `presupuesto ${maxResponseTokens} tokens). La respuesta quedó incompleta — ` +
                    `pedile "continúa" para seguirla.\n`,
                model,
                tabId
            });
        }
        recordDiag({
            kind: 'end',
            model,
            ms: Date.now() - queueStartedAt,
            detail: `finish=${lastFinish || 'stop'} · chars=${answerText.length} · ~${estimateTokens(answerText)} tok`
        });

        ctx.saveTabHistory?.(
            resolveHistoryKey(ctx.historyKey, tabId),
            historyUserContent(userPrompt || fullPrompt, ctx.autoFollowUp),
            answerText
        );
        clearAgentActivity();
        view.webview.postMessage({ type: 'streamComplete', model, tabId });
        await ctx
            .maybeAutoTriggerDiff(userPrompt || fullPrompt, answerText, extractedPath, includeActiveFile)
            .catch(() => {
                /* best-effort: un fallo del diff no debe marcar el stream como error */
            });
    } catch (err: unknown) {
        clearIdleTimer();
        const partial = emitter ? emitter.finish().answer : ctx.lastBotResponse.text || '';
        ctx.lastBotResponse.text = partial;
        // Wave 036: el error entra al anillo de diagnóstico (abort del
        // usuario = info, no error — es una decisión, no una falla).
        recordDiag({
            kind: isAbortErr(err) ? 'info' : 'error',
            model,
            detail: isAbortErr(err)
                ? idleTimedOut
                    ? 'stream estancado (watchdog de inactividad)'
                    : timedOut
                      ? 'timeout esperando el primer token'
                      : 'cancelado por el usuario'
                : String(errMsg(err)).slice(0, 200)
        });
        appendAppLog(
            `stream ${isAbortErr(err) ? 'abortado' : 'error'} (${model}): ` +
                (idleTimedOut
                    ? 'watchdog de inactividad'
                    : timedOut
                      ? 'timeout primer token'
                      : isAbortErr(err)
                        ? 'stop del usuario'
                        : String(errMsg(err)).slice(0, 180))
        );

        if (isAbortErr(err)) {
            if (timedOut) {
                const waited = Math.round(timeoutMs / 1000);
                clearAgentActivity();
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

            // Wave 053: el proveedor dejó de enviar datos tras el primer
            // token. No es un abort del usuario: se reporta y se conserva lo
            // parcial (el reader se cancela en finally).
            if (idleTimedOut) {
                clearAgentActivity();
                view.webview.postMessage({
                    type: 'streamError',
                    model,
                    tabId,
                    error:
                        `⚠️ '${model}' dejó de enviar datos durante ${Math.max(1, Math.round(idleTimeoutMs / 1000))}s.\n\n` +
                        `💡 La respuesta parcial quedó en el chat. Reintenta o elige otro modelo; si se repite, revisa la conectividad del proveedor.`
                });
                return;
            }

            // Cancelación del usuario: NO es un error. Se conserva la respuesta
            // parcial (si la hubo) y se avisa al webview para cerrar el spinner.
            if (partial.trim()) {
                ctx.saveTabHistory?.(
                    resolveHistoryKey(ctx.historyKey, tabId),
                    historyUserContent(userPrompt || fullPrompt, ctx.autoFollowUp),
                    partial
                );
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

        clearAgentActivity();
        view.webview.postMessage({
            type: 'streamError',
            model,
            tabId,
            error: `Error de API Remota (${model}): ${errMsg(err)}`
        });
    } finally {
        clearIdleTimer();
        if (onAbort) signal.removeEventListener('abort', onAbort);
        clearInterval(heartbeatId); // sin latido colgado tras terminar/abortar
        clearTimeout(timeoutId);
        if (reader) {
            await reader.cancel().catch(() => {
                /* ya cerrado */
            });
        }
        ctx.clearAbort();
    }
}
