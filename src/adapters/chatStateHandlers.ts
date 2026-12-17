/**
 * Giskard Assistant VSCode Extension — Adapter: Chat State Handlers
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Extracted from chatWebview.ts (v4.3.0 decomposition, wave 6).
 * Models list assembly, provider settings, CLI actions and chat tab history.
 */

import * as vscode from 'vscode';
import { ConnectionStore } from '../core/connectionStore';
import { fetchLlmModelsGrouped, execCliCommand, getConnectorUrl } from '../core/api';
import { fetchOllamaModels } from '../core/providers';
import { ConnectionModelsGroup } from '../core/api';
import { HostToWebviewMessage } from '../core/webviewContract';
import { DEFAULT_MAX_TOOL_ROUNDS, DEFAULT_TOOL_CONTEXT_TOKENS, clampToolRounds } from '../core/toolBudget';
import { errMsg } from '../core/errMsg';

export interface ChatStateContext {
    view?: vscode.WebviewView;
    panel?: vscode.WebviewPanel;
    store: ConnectionStore;
    /** Mapa modelo → ConnectionModelsGroup, compartido con _handlePrompt */
    modelConnectionMap: Map<string, ConnectionModelsGroup>;
    postMessage(message: HostToWebviewMessage): void;
    extensionContext?: vscode.ExtensionContext;
}

export async function sendModelsList(ctx: ChatStateContext): Promise<void> {
    if (!ctx.view && !ctx.panel) return;

    const enabledModels = ctx.store.getEnabledModels();

    const activeConn = ctx.store.getActive();
    const activeTag = activeConn?.tag || 'giskard-sys';
    const activeName = activeConn?.name || (activeConn?.type === 'remote' ? 'Remote API' : 'Backend local');

    const groups = await fetchLlmModelsGrouped().catch(() => []);

    const ollamaConn = ctx.store.getAll().find((c) => c.tag === 'ollama' || c.url.includes(':11434'));
    const ollamaUrl = ollamaConn?.url || 'http://127.0.0.1:11434';
    const localModels = await fetchOllamaModels(ollamaUrl).catch(() => []);

    const flatGroupModels: string[] = [];
    ctx.modelConnectionMap.clear();
    groups.forEach((g) => {
        if (g && Array.isArray(g.models)) {
            flatGroupModels.push(...g.models);
            g.models.forEach((m) => {
                if (m) ctx.modelConnectionMap.set(m, g);
            });
        }
    });

    // Solo los modelos de conexiones ACTIVAS son candidatos visibles (las
    // conexiones deshabilitadas —p. ej. Ollama apagado— quedan fuera).
    // `fetchLlmModelsGrouped` ya consulta TODAS las conexiones activas; antes
    // se llamaba también a fetchLlmModels() y se repetían todas las requests.
    const knownModels = new Set(flatGroupModels.filter((m) => Boolean(m)));

    // Regla estricta del picker: SOLO lo que el usuario habilitó en el sidebar,
    // existente en conexiones ACTIVAS. El webview recibe la lista YA filtrada
    // (antes le mandábamos el store completo y pintaba modelos desconectados).
    // Si el catálogo remoto falló por red (knownModels vacío), NO se vacía el
    // picker: se cae a la lista habilitada del store.
    const visibleModels =
        knownModels.size === 0
            ? enabledModels
            : enabledModels.filter((m) => knownModels.has(m) || m.startsWith('local:'));

    ctx.postMessage({ type: 'setEnabledModels', enabledModels: visibleModels });

    const config = vscode.workspace.getConfiguration('giskard-assistant');

    // Modo de permisos de tools para el gate del webview (ask = aprobar cada
    // write/exec; auto = confianza sin tarjeta). Default ask.
    ctx.postMessage({
        type: 'toolPermissionMode',
        mode: vscode.workspace.isTrusted ? config.get<'ask' | 'auto'>('toolPermissions', 'ask') : 'ask'
    });

    // Wave 100: auto-chequeo tras escribir (default off: cada escritura lanza
    // el chequeo del proyecto y el resultado vuelve al modelo).
    ctx.postMessage({
        type: 'toolCheckConfig',
        autoCheck: config.get<boolean>('autoCheckAfterWrite', false)
    });

    // Presupuesto anti-bucle del webview (wave 022/023): el limite real es la
    // ventana de tokens del modelo; las rondas quedan como fusible. Aqui se
    // publica un default seguro hasta que handlePrompt conozca el modelo activo.
    const configuredRounds = config.get<number>('maxToolRounds', DEFAULT_MAX_TOOL_ROUNDS);
    ctx.postMessage({
        type: 'toolLoopLimits',
        maxRounds: clampToolRounds(configuredRounds),
        contextTokens: DEFAULT_TOOL_CONTEXT_TOKENS
    });

    const isGiskardSysEnabled = config.get<boolean>(
        'localBackend.enabled',
        config.get<boolean>('giskardSys.enabled', false)
    );
    // Wave 014: el badge del chat refleja la conexión ACTIVA de verdad — no un
    // falso "Ollama Directo" cuando lo que hay montado es una conexión remota
    // (NVIDIA NIM, DeepSeek, Kimi, Qwen…). Prioridad: setting backend local >
    // conexión remota activa > Ollama directo.
    const connectionMode = isGiskardSysEnabled
        ? 'giskardSysActive'
        : activeConn?.type === 'remote'
          ? 'remoteActive'
          : 'ollamaDirect';
    const connectionTag = connectionMode === 'remoteActive' ? activeTag : undefined;

    ctx.postMessage({
        type: 'modelsList',
        models: visibleModels,
        enabledModels: visibleModels,
        groups,
        localModels,
        activeTag,
        activeName,
        currentUrl: getConnectorUrl(),
        connectionMode,
        connectionTag
    });
}

export async function handleSaveSettings(
    ctx: ChatStateContext,
    provider: string,
    _baseUrl?: string,
    _apiKey?: string
): Promise<void> {
    try {
        const res = await execCliCommand('config', 'update', provider);
        if (res.success) {
            vscode.window.showInformationMessage(`✓ Proveedor IA actualizado a: ${provider}`);
        } else {
            ctx.view?.webview.postMessage({ type: 'settingsError', error: res.error });
        }
    } catch (err: unknown) {
        ctx.view?.webview.postMessage({ type: 'settingsError', error: errMsg(err) });
    }
}

export async function handleAction(ctx: ChatStateContext, action: string): Promise<void> {
    if (!ctx.view) return;
    try {
        const resData = await execCliCommand('rtk', action);
        const text = resData.success ? resData.data : `Error Ejecución: ${resData.error}`;
        ctx.view.webview.postMessage({ type: 'actionResult', text });
    } catch (err: unknown) {
        ctx.view.webview.postMessage({ type: 'streamError', error: errMsg(err) });
    }
}

/** Fase 4a: persist chat tabs history in workspaceState */
export async function saveChatHistory(ctx: ChatStateContext, tabs: unknown[]): Promise<void> {
    if (!ctx.extensionContext || !Array.isArray(tabs) || tabs.length === 0) return;
    try {
        // Cap payload: keep the most recent 2 tabs if the serialized history is large
        let safeTabs = tabs;
        const serialized = JSON.stringify(tabs);
        if (serialized && serialized.length > 90000) {
            safeTabs = tabs.slice(-2);
        }
        await ctx.extensionContext.workspaceState.update('giskard.chatTabs', safeTabs);
    } catch {
        /* non-critical: history persistence is best-effort */
    }
}

/** Fase 4a: restore chat tabs from workspaceState and push to the webview */
export async function restoreChatHistory(ctx: ChatStateContext): Promise<void> {
    if (!ctx.extensionContext || !ctx.view) return;
    try {
        const tabs = ctx.extensionContext.workspaceState.get<unknown[]>('giskard.chatTabs', []);
        if (Array.isArray(tabs) && tabs.length > 0) {
            ctx.view.webview.postMessage({ type: 'chatHistoryRestored', tabs });
        }
    } catch {
        /* non-critical */
    }
}
