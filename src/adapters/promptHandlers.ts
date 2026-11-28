/**
 * Giskard Assistant VSCode Extension — Adapter: Prompt Handlers
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Extraído de chatWebview.ts (v4.3.0 wave 9): el orquestador _handlePrompt.
 * Recibe el host vía PromptHost (structurally satisfied por el adapter del chat).
 */

import * as vscode from 'vscode';
import { ConnectionModelsGroup } from '../core/api';
import { ConnectionStore } from '../core/connectionStore';
import { getModelMaxContextWindow } from '../core/contextWindow';
import { isLoopbackUrl } from '../core/localUrl';
import { onTurnComplete } from './turnNotifications';
import { AgentState, AgentLoopContext, loadProjectRules, agentLoopOllama } from './agentLoop';
import { buildTabHistoryKey } from '../core/chatHistory';
import { DiffContext, maybeAutoTriggerDiff } from './diffHandlers';
import {
    DEFAULT_MAX_TOOL_ROUNDS,
    clampToolRounds,
    resolveToolContextTokens,
    toolContextShare
} from '../core/toolBudget';
import { handleOpenFile } from './toolHandlers';
import { clearAgentActivity } from './statusBar';
import { streamFromGiskardSys, StreamContext } from './streamManager';
import { getActiveMcpPromptContext } from './mcpHandlers';
import { getConnectorUrl } from '../core/api';
import {
    buildSystemHeader,
    extractOpenFileTarget,
    includeActiveFileContext,
    injectWorkspacePrefix,
    maybeApplyLastResponse,
    PROVIDER_DISPLAY_NAMES,
    resolvePromptTarget
} from './promptBuilder';
import { errMsg, isAbortErr } from '../core/errMsg';

/** Dependencias del orquestador de prompts (implementado por GiskardChatWebviewProvider). */
export interface PromptHost {
    getView(): vscode.WebviewView | undefined;
    store: ConnectionStore;
    agentState: AgentState;
    modelConnectionMap: Map<string, ConnectionModelsGroup>;
    isLocalStreaming(): boolean;
    setLocalStreaming(v: boolean): void;
    getAbort(): AbortController | null;
    setAbort(controller: AbortController | null): void;
    agentCtx(): AgentLoopContext;
    diffCtx(): DiffContext;
    streamRemote(
        baseUrl: string,
        apiKey: string,
        model: string,
        fullPrompt: string,
        userPrompt?: string,
        extractedPath?: string,
        includeActiveFile?: boolean,
        tabId?: string,
        connectionTag?: string,
        autoFollowUp?: boolean,
        chatId?: string
    ): Promise<void>;
    streamOllamaFallback(
        fullPrompt: string,
        targetModel: string,
        userPrompt?: string,
        extractedPath?: string,
        includeActiveFile?: boolean,
        customOllamaUrl?: string,
        tabId?: string
    ): Promise<void>;
    resolveGiskardSysOllama(connectorUrl: string): Promise<string | null>;
}

export async function handlePrompt(
    host: PromptHost,
    prompt: string,
    model: string,
    includeActiveFile: boolean,
    contextType: string,
    tabId?: string,
    autoFollowUp?: boolean,
    chatId?: string
): Promise<void> {
    const view = host.getView();
    if (!view) return;
    const turnStart = Date.now(); // wave 123: notificación de tarea larga

    // Auto-open file if prompt explicitly requests opening a file. En un
    // auto-follow-up el "prompt" es contexto de archivos, no una orden del
    // usuario: no se deben disparar efectos laterales (abrir editor / apply).
    let targetPathMatch: string | undefined;
    if (!autoFollowUp) {
        targetPathMatch = extractOpenFileTarget(prompt);
        if (targetPathMatch) {
            await handleOpenFile(targetPathMatch);
        }

        // Conversational apply flow ("aplícala", "hazlo", "sí"...) — promptBuilder
        if (await maybeApplyLastResponse(host, prompt, model, tabId, targetPathMatch)) return;
    }

    let fullPrompt = prompt;

    host.agentState.lastTabId = tabId;

    // Reglas de proyecto automáticas: AGENTS.md / CLAUDE.md / .cursorrules / README.md
    const projectRules = await loadProjectRules();

    // 1. Check if Giskard-Sys active connection is present
    const giskardConn = host.store.getActiveLocal();
    const isGiskardActive =
        giskardConn && (giskardConn.tag === 'giskard-sys' || giskardConn.url.includes(':3500'));

    // 2. Check active MCP context
    const mcpContext = getActiveMcpPromptContext(host.store);

    // System header: reglas + capacidades + memoria + MCP/seguridad (promptBuilder)
    const systemHeader = await buildSystemHeader({
        projectRules,
        isGiskardActive: Boolean(isGiskardActive),
        giskardUrl: giskardConn?.url || '',
        mcpContext
    });
    fullPrompt = systemHeader + fullPrompt;

    // Passive workspace context injection
    fullPrompt = injectWorkspacePrefix(fullPrompt);

    const activeConn = host.store.getActive();
    const enabledModels = host.store.getEnabledModels();
    let targetModel = model || enabledModels[0] || '';

    // Wave 019: un id bloqueado (404 de cuenta) no debe volver a golpear al
    // proveedor aunque venga de una pestaña restaurada o del picker viejo.
    if (targetModel && host.store.isModelUnavailable(targetModel)) {
        const fallback = enabledModels.find((m) => m !== targetModel) || '';
        if (!fallback) {
            view.webview.postMessage({
                type: 'streamError',
                model: targetModel,
                tabId,
                error: `⚠️ El modelo '${targetModel}' está bloqueado porque el proveedor lo rechazó para tu cuenta/API key (404).\n\n💡 Renueva la API key y ejecuta "Giskard: Reactivar modelos no disponibles", o habilita otro modelo en el árbol.`
            });
            return;
        }
        view.webview.postMessage({
            type: 'modelFallback',
            from: targetModel,
            to: fallback,
            reason: 'Modelo bloqueado por 404 de cuenta',
            tabId
        });
        targetModel = fallback;
    }

    if (!targetModel) {
        view.webview.postMessage({
            type: 'streamError',
            tabId,
            error: '⚠️ Sin conexión ni modelos disponibles. Por favor verifica tus conexiones activas o añade una nueva en Settings ⚙️.'
        });
        return;
    }
    const maxContext = getModelMaxContextWindow(targetModel);

    // Intelligent Connection-Aware Provider Resolution
    const connGroup = host.modelConnectionMap.get(targetModel);

    // Intelligent Connection-Aware Provider Resolution (promptBuilder)
    const target = await resolvePromptTarget(host.store, targetModel, connGroup);
    const isRemoteConnection = target.isRemoteConnection;
    const resolvedRemoteUrl = target.resolvedRemoteUrl;
    const apiKey = target.apiKey;
    const targetTag = target.targetTag;

    // Wave 023: el presupuesto real es la ventana de tokens del modelo. Se
    // publica antes de generar para que el bucle de tools del webview arme el
    // follow-up con el tamano correcto (35% remoto con historial, 75% sin el).
    const config = vscode.workspace.getConfiguration('giskard-assistant');
    // Wave 038: historial aislable por (modelo, proveedor) — el host conoce
    // el tag exacto, así que la clave del hilo se calcula acá.
    const isolateHistory = config.get<boolean>('isolateHistoryByModel', false);
    const buildHistoryKey = (model: string) => buildTabHistoryKey(tabId, model, targetTag, isolateHistory);
    const overrides = host.store.getModelOverrides(targetModel);
    view.webview.postMessage({
        type: 'toolLoopLimits',
        maxRounds: clampToolRounds(config.get<number>('maxToolRounds', DEFAULT_MAX_TOOL_ROUNDS)),
        contextTokens: resolveToolContextTokens(
            targetModel,
            overrides?.numPredict,
            toolContextShare(isRemoteConnection),
            config.get<number>('maxToolContextTokens', 0)
        )
    });

    if (includeActiveFile) {
        fullPrompt = includeActiveFileContext(fullPrompt, maxContext, targetModel);
    }

    // ── Local Model Concurrency Lock ──────────────────────────────────────
    if (!isRemoteConnection) {
        if (host.isLocalStreaming()) {
            view.webview.postMessage({
                type: 'streamError',
                model: targetModel,
                tabId,
                error: `⚠️ Modelo local ocupado.\n\nYa hay un modelo local en ejecución en otro sub-chat. Los modelos locales requieren recursos exclusivos de cómputo.\n\n💡 Espera a que el chat anterior termine antes de iniciar otro modelo local.`
            });
            return;
        }
        host.setLocalStreaming(true);
    }

    // ── Resolve Provider Display Name ─────────────────────────────────────
    let _providerDisplay: string;
    if (isRemoteConnection) {
        const _tagUp = (targetTag || 'remote').toUpperCase();
        _providerDisplay = PROVIDER_DISPLAY_NAMES[_tagUp] || `${_tagUp} API`;
    } else {
        _providerDisplay = targetTag === 'ollama' ? 'Ollama (local)' : 'Giskard-Sys Backend (local)';
    }

    view.webview.postMessage({
        type: 'streamStatus',
        phase: 'connecting',
        provider: _providerDisplay,
        isLocal: !isRemoteConnection,
        model: targetModel,
        tabId
    });

    try {
        // ── Outer try for local model lock cleanup ────────────────────────

        // 1. Explicit Local Ollama Model (starts with "local:")
        if (targetModel.startsWith('local:')) {
            const localModelName = targetModel.replace(/^local:/, '');
            const ollamaUrl =
                targetTag === 'ollama' && resolvedRemoteUrl ? resolvedRemoteUrl : 'http://127.0.0.1:11434';
            // Fase 2: host-side agent loop with real message history
            const systemMsg = systemHeader.trim();
            const userMsg = fullPrompt.replace(systemHeader, '').trim();
            await agentLoopOllama(
                host.agentCtx(),
                systemMsg,
                userMsg,
                localModelName,
                ollamaUrl,
                prompt,
                targetPathMatch,
                includeActiveFile,
                tabId,
                buildHistoryKey(localModelName)
            );
            return;
        }

        // 2. REMOTE AI MODELS (Direct communication with remote AI provider endpoints)
        if (isRemoteConnection) {
            // Wave 108: loopback sin key = proveedor local (LM Studio, vLLM,
            // proveedor falso del harness). No exigir API Key ahí.
            const connUrlForKey =
                resolvedRemoteUrl || host.store.getConnectionByTag(targetTag)?.url || activeConn?.url || '';
            const localWithoutKey = isLoopbackUrl(connUrlForKey);
            if ((!apiKey || !apiKey.trim()) && !localWithoutKey) {
                const vendorTag =
                    targetTag ||
                    (targetModel.includes('/') ? targetModel.split('/')[0].toLowerCase() : 'remote');
                // Try to find if the connection exists but just has no key stored
                const existingConn = host.store.getConnectionByTag(vendorTag);
                const hasConn = !!existingConn;
                const connName = existingConn?.name || vendorTag.toUpperCase();
                const errDetail = hasConn
                    ? `La conexión **${connName}** existe pero su API Key no está guardada (o se perdió al reinstalar).\n\n💡 Ve a Settings ⚙️ → Saved AI Connections → encuentra **${connName}** → pega tu API Key y haz clic en **Guardar** o **Activate**.`
                    : `No existe ninguna conexión con Tag '${vendorTag}'.\n\n💡 Ve a Settings ⚙️ → Saved AI Connections → crea una nueva conexión con Tag '${vendorTag}' y pega tu API Key.`;
                view.webview.postMessage({
                    type: 'streamError',
                    model: targetModel,
                    tabId,
                    error: `⚠️ API Key no encontrada para **${_providerDisplay}** (${targetModel}).\n\n${errDetail}`
                });
                return;
            }
            const remoteUrl = resolvedRemoteUrl || activeConn?.url;
            if (!remoteUrl) {
                const vendorTag =
                    targetTag ||
                    (targetModel.includes('/') ? targetModel.split('/')[0].toLowerCase() : 'remote');
                view.webview.postMessage({
                    type: 'streamError',
                    model: targetModel,
                    tabId,
                    error: `⚠️ No Base URL configured for remote connection tag '${vendorTag}'. Please check Settings ⚙️.`
                });
                return;
            }
            await host.streamRemote(
                remoteUrl,
                apiKey,
                targetModel,
                fullPrompt,
                prompt,
                targetPathMatch,
                includeActiveFile,
                tabId,
                targetTag,
                autoFollowUp,
                chatId
            );
            return;
        }

        // 3. Active Connection is OLLAMA DIRECT
        if (targetTag === 'ollama') {
            const ollamaUrl = resolvedRemoteUrl || activeConn?.url || 'http://127.0.0.1:11434';
            // Fase 2: host-side agent loop with real message history
            const systemMsg = systemHeader.trim();
            const userMsg = fullPrompt.replace(systemHeader, '').trim();
            await agentLoopOllama(
                host.agentCtx(),
                systemMsg,
                userMsg,
                targetModel,
                ollamaUrl,
                prompt,
                targetPathMatch,
                includeActiveFile,
                tabId,
                buildHistoryKey(targetModel)
            );
            return;
        }

        // 4. DEFAULT: Route through Giskard-Sys Backend Giskard-Sys
        const connectorUrl = resolvedRemoteUrl || activeConn?.url || getConnectorUrl();

        // 4.1 MEJORA: si el backend giskard-sys sirve modelos locales de Ollama
        // (active_provider == "ollama"), usar el bucle agente host-side con
        // lectura real de archivos y multi-paso, en vez del streaming ciego de
        // un solo paso. Las herramientas de escritura y /exec siguen pasando
        // por giskard-sys (sandbox + auditoría), por lo que la seguridad se mantiene.
        const giskardSysOllama = await host.resolveGiskardSysOllama(connectorUrl);
        if (giskardSysOllama) {
            const systemMsg = systemHeader.trim();
            const userMsg = fullPrompt.replace(systemHeader, '').trim();
            // Wave 062: el loop local necesita un AbortController vivo para
            // que el botón Stop corte el modelo y las tools.
            const loopAbort = new AbortController();
            host.setAbort(loopAbort);
            try {
                await agentLoopOllama(
                    host.agentCtx(),
                    systemMsg,
                    userMsg,
                    targetModel,
                    giskardSysOllama,
                    prompt,
                    targetPathMatch,
                    includeActiveFile,
                    tabId,
                    buildHistoryKey(targetModel)
                );
            } finally {
                if (host.getAbort() === loopAbort) host.setAbort(null);
            }
            return;
        }

        host.setAbort(new AbortController());
        const abortController = host.getAbort()!;
        const lastBotResponse = { text: '' };
        const streamCtx: StreamContext = {
            view,
            abortController,
            lastBotResponse,
            overrides: host.store.getModelOverrides(targetModel)
        };

        try {
            // Una sola implementación de stream giskard-sys (streamManager):
            // antes este archivo duplicaba el parser SSE y el manejo de headers.
            await streamFromGiskardSys(streamCtx, connectorUrl, fullPrompt, targetModel, tabId, prompt);
            const answerText = lastBotResponse.text;
            host.agentState.lastBotResponse = answerText;
            clearAgentActivity();
            if (!answerText.trim()) {
                // Red de seguridad: stream vacío sin error HTTP → dar un mensaje
                // útil en vez de dejar la pantalla en blanco.
                view.webview.postMessage({
                    type: 'streamError',
                    model: targetModel,
                    tabId,
                    error: '⚠️ El backend no devolvió ninguna respuesta. Verifica que el modelo exista en Ollama y que el motor esté corriendo (http://localhost:11434).'
                });
                return;
            }
            view.webview.postMessage({ type: 'streamComplete', model: targetModel, tabId });
            // Waves 123/124: notificación de tarea larga + tokens de sesión
            onTurnComplete(fullPrompt, answerText, targetModel, turnStart);
            await maybeAutoTriggerDiff(
                host.diffCtx(),
                prompt,
                answerText,
                targetPathMatch,
                includeActiveFile
            );
        } catch (err: unknown) {
            if (err instanceof Error && err.name === 'AbortError') {
                // Cancelación del usuario: conservar la respuesta parcial y
                // cerrar el spinner del webview (antes quedaba "generando").
                const partial = lastBotResponse.text;
                host.agentState.lastBotResponse = partial;
                clearAgentActivity();
                view.webview.postMessage({
                    type: 'streamAborted',
                    model: targetModel,
                    tabId,
                    partial: partial.trim() ? partial : undefined
                });
                return;
            }

            // Wave 122: cadena de modelos — fallo de proveedor (502/timeout/
            // rate-limit) → reintentar con el siguiente de la cadena configurada
            // (misma conexión) antes de caer al Ollama local.
            const chain = String(
                vscode.workspace.getConfiguration('giskard-assistant').get('modelFallback', '') || ''
            )
                .split(',')
                .map((m) => m.trim())
                .filter(Boolean);
            const next = chain.find((m) => m && m !== targetModel && !host.store.isModelUnavailable(m));
            if (next) {
                view.webview.postMessage({
                    type: 'modelFallback',
                    from: targetModel,
                    to: next,
                    reason: `Proveedor falló: ${errMsg(err).slice(0, 90)}`,
                    tabId
                });
                await handlePrompt(
                    host,
                    prompt,
                    next,
                    includeActiveFile,
                    contextType,
                    tabId,
                    autoFollowUp,
                    chatId
                );
                return;
            }

            try {
                view.webview.postMessage({ type: 'offlineMode', active: true });
                view.webview.postMessage({
                    type: 'streamStatus',
                    phase: 'connecting',
                    provider: 'Ollama (local · fallback)',
                    isLocal: true,
                    model: targetModel,
                    tabId
                });
                await host.streamOllamaFallback(
                    fullPrompt,
                    targetModel,
                    prompt,
                    targetPathMatch,
                    includeActiveFile,
                    undefined,
                    tabId
                );
            } catch (fallbackErr: unknown) {
                if (!isAbortErr(fallbackErr)) {
                    view.webview.postMessage({
                        type: 'streamError',
                        model: targetModel,
                        tabId,
                        error: `Conexión fallida y Ollama offline: ${errMsg(err)}`
                    });
                }
            }
        } finally {
            host.setAbort(null);
        }
    } finally {
        // ── Outer finally: clear local model lock ─────────────────────
        if (!isRemoteConnection) {
            host.setLocalStreaming(false);
        }
    }
}
