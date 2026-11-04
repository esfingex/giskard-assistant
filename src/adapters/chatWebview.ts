/**
 * Giskard Assistant VSCode Extension — Adapter: Chat Webview Sidebar
 * Copyright (C) 2025-2026 Giskard Project
 *
 * All HTML layout CSS lives in src/adapters/htmlShell.ts.
 * MCP operations live in src/adapters/mcpHandlers.ts.
 * Tool call bridge ops live in src/adapters/toolHandlers.ts.
 */

import * as vscode from 'vscode';
import { ConnectionModelsGroup, resetSession } from '../core/api';
import { ConnectionStore } from '../core/connectionStore';
import { EventBus, EventPayload } from '../core/eventBus';
import { getHtmlForWebview } from './htmlShell';
import { sendMcpServersList } from './mcpHandlers';

import { clearAgentActivity } from './statusBar';
import { ChatMessage, getModelMaxContextWindow, trimHistory } from '../core/contextWindow';
import { buildTabHistoryKey } from '../core/chatHistory';
import { AgentState, AgentLoopContext, autoVerifyAndFix } from './agentLoop';
import {
    StreamContext,
    streamFromOllamaLegacy,
    streamOllamaChat,
    streamFromRemoteApi,
    RemoteStreamContext,
    resolveGiskardSysOllama
} from './streamManager';
import { HostToWebviewMessage } from '../core/webviewContract';
import { DiffContext, maybeAutoTriggerDiff } from './diffHandlers';
import { KnowledgeContext } from './knowledgeHandlers';
import { ChatStateContext, sendModelsList } from './chatStateHandlers';
import { ChatRouterDeps, setWebviewMessageListener } from './messageRouter';
import { PromptHost, handlePrompt } from './promptHandlers';
import { ConnectionsContext, sendConnectionsList } from './connectionsHandlers';

export class GiskardChatWebviewProvider implements vscode.WebviewViewProvider {
    public static readonly viewType = 'giskard-assistant.chatView';

    private _view?: vscode.WebviewView;
    private _activeAbortController: AbortController | null = null;
    private _localModelStreaming: boolean = false;
    private _modelConnectionMap: Map<string, ConnectionModelsGroup> = new Map();

    /** Últimos modelo/URL/tab usados — para el bucle auto-corrector con tests */
    private _agentState: AgentState = { lastModel: '', lastOllamaUrl: '', lastBotResponse: '' };

    /** Fase 2: per-tab chat history (messages[]) for the host-side agent loop */
    private _tabHistory: Map<string, ChatMessage[]> = new Map();
    private readonly _agentLoopBudget = 28000; // safe margin under the 32K local window

    /** Snapshots of AI edits (original content) for one-click revert */

    constructor(
        private readonly _extensionUri: vscode.Uri,
        private readonly _store: ConnectionStore,
        private readonly _context?: vscode.ExtensionContext
    ) {
        EventBus.instance.onDidChange(async (e: EventPayload) => {
            if (
                e.event === 'modelsUpdated' ||
                e.event === 'modelToggled' ||
                e.event === 'connectionChanged'
            ) {
                await this.refreshState();
            }
        });
    }

    /** Revert the most recent AI edit (Fase 3: snapshot + revert) */
    public async resolveWebviewView(
        webviewView: vscode.WebviewView,
        _context: vscode.WebviewViewResolveContext,
        _token: vscode.CancellationToken
    ) {
        this._view = webviewView;

        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: [this._extensionUri]
        };

        webviewView.webview.html = await getHtmlForWebview(this._extensionUri, webviewView.webview);

        this._setWebviewMessageListener(webviewView.webview);

        await this.refreshState();
    }

    private _panel?: vscode.WebviewPanel;

    public async attachPanel(panel: vscode.WebviewPanel) {
        this._panel = panel;
        panel.webview.options = {
            enableScripts: true,
            localResourceRoots: [this._extensionUri]
        };

        panel.webview.html = await getHtmlForWebview(this._extensionUri, panel.webview);
        this._setWebviewMessageListener(panel.webview);

        panel.onDidDispose(() => {
            if (this._activeAbortController) {
                this._activeAbortController.abort();
            }
            this._panel = undefined;
        });

        await this.refreshState();
    }

    public get view(): vscode.WebviewView | undefined {
        return this._view;
    }

    public async refreshState() {
        const enabledModels = this._store.getEnabledModels();
        const patterns = this._store.getExclusionPatterns();

        if (this._view) {
            this._view.webview.postMessage({ type: 'setEnabledModels', enabledModels });
            this._view.webview.postMessage({ type: 'exclusionPatternsLoaded', patterns });
        }
        if (this._panel) {
            this._panel.webview.postMessage({ type: 'setEnabledModels', enabledModels });
            this._panel.webview.postMessage({ type: 'exclusionPatternsLoaded', patterns });
        }

        await sendConnectionsList(this._adapterCtx());
        await sendModelsList(this._stateCtx());
        if (this._view) await sendMcpServersList(this._view, this._store);
    }

    public postMessage(message: HostToWebviewMessage) {
        if (this._view) {
            this._view.webview.postMessage(message);
        }
        if (this._panel) {
            this._panel.webview.postMessage(message);
        }
    }

    public injectCodeContext(contextBlock: {
        relativePath: string;
        startLine: number;
        endLine: number;
        code: string;
        lang: string;
    }) {
        this.postMessage({
            type: 'injectCodeSnippet',
            contextBlock
        });
    }

    /** Dependencias del router de mensajes (decomposition wave 6b) */
    private _routerDeps(): ChatRouterDeps {
        return {
            getView: () => this._view,
            abortActive: () => {
                if (this._activeAbortController) {
                    this._activeAbortController.abort();
                    this._activeAbortController = null;
                }
            },
            tabHistory: this._tabHistory,
            resetSession: () => resetSession(),
            refreshState: () => this.refreshState(),
            handlePrompt: (prompt, model, includeActiveFile, contextType, tabId, autoFollowUp) =>
                this._handlePrompt(
                    prompt,
                    model || '',
                    Boolean(includeActiveFile),
                    contextType || 'none',
                    tabId,
                    autoFollowUp
                ),
            store: this._store,
            adapterCtx: () => this._adapterCtx(),
            stateCtx: () => this._stateCtx(),
            diffCtx: () => this._diffCtx(),
            agentCtx: () => this._agentCtx(),
            knowledgeCtx: () => this._knowledgeCtx()
        };
    }

    /** Contexto para el adapter de estado (decomposition wave 6) */
    private _stateCtx(): ChatStateContext {
        return {
            view: this._view,
            panel: this._panel,
            store: this._store,
            modelConnectionMap: this._modelConnectionMap,
            postMessage: (m) => this.postMessage(m),
            extensionContext: this._context
        };
    }

    /** Contexto para el adapter de conocimiento (decomposition wave 5) */
    private _knowledgeCtx(): KnowledgeContext {
        return { view: this._view, store: this._store };
    }

    /** Contexto para el adapter de diffs (decomposition wave 4) */
    private _diffCtx(): DiffContext {
        return {
            onEditApplied: () =>
                autoVerifyAndFix(this._agentCtx()).catch(() => {
                    /* best-effort */
                })
        };
    }

    /** Contexto para el adapter del bucle agéntico (decomposition wave 3) */
    private _agentCtx(): AgentLoopContext {
        return {
            view: this._view,
            agentState: this._agentState,
            tabHistory: this._tabHistory,
            streamChat: (messages, model, ollamaUrl, tabId) =>
                this._streamOllamaChat(messages, model, ollamaUrl, tabId),
            maybeAutoTriggerDiff: (u, r, pf, f) => maybeAutoTriggerDiff(this._diffCtx(), u, r, pf, f),
            handlePrompt: (prompt, model, includeFile, mode, tabId) =>
                this._handlePrompt(prompt, model || '', Boolean(includeFile), mode || 'none', tabId),
            clearAbort: () => {
                this._activeAbortController = null;
            },
            firstEnabledModel: () => this._store.getEnabledModels()[0] || '',
            getOverrides: (model) => this._store.getModelOverrides(model)
        };
    }

    /** Contexto compartido para los adapters extraídas (decomposition wave 2+) */
    private _adapterCtx(): ConnectionsContext {
        return {
            view: this._view,
            panel: this._panel,
            store: this._store,
            postMessage: (m) => this.postMessage(m),
            refreshState: () => this.refreshState()
        };
    }

    private async _handlePrompt(
        prompt: string,
        model: string,
        includeActiveFile: boolean,
        contextType: string,
        tabId?: string,
        autoFollowUp?: boolean
    ) {
        await handlePrompt(
            this._promptHost(),
            prompt,
            model,
            includeActiveFile,
            contextType,
            tabId,
            autoFollowUp
        );
    }

    /** Host para el adapter del orquestador de prompts (wave 9) */
    private _promptHost(): PromptHost {
        return {
            getView: () => this._view,
            store: this._store,
            agentState: this._agentState,
            modelConnectionMap: this._modelConnectionMap,
            isLocalStreaming: () => this._localModelStreaming,
            setLocalStreaming: (v) => {
                this._localModelStreaming = v;
            },
            getAbort: () => this._activeAbortController,
            setAbort: (c) => {
                this._activeAbortController = c;
            },
            agentCtx: () => this._agentCtx(),
            diffCtx: () => this._diffCtx(),
            streamRemote: (
                baseUrl,
                apiKey,
                mdl,
                fullPrompt,
                userPrompt,
                extractedPath,
                includeActiveFile,
                tabId,
                connectionTag,
                autoFollowUp
            ) =>
                this._streamFromRemoteApi(
                    baseUrl,
                    apiKey,
                    mdl,
                    fullPrompt,
                    userPrompt,
                    extractedPath,
                    includeActiveFile,
                    tabId,
                    connectionTag,
                    autoFollowUp
                ),
            streamOllamaFallback: (
                fullPrompt,
                mdl,
                userPrompt,
                extractedPath,
                includeActiveFile,
                customOllamaUrl,
                tabId
            ) =>
                this._streamFromOllamaFallback(
                    fullPrompt,
                    mdl,
                    userPrompt,
                    extractedPath,
                    includeActiveFile,
                    customOllamaUrl,
                    tabId
                ),
            resolveGiskardSysOllama: (url) => this._resolveGiskardSysOllama(url)
        };
    }

    /** Streams directly from Remote OpenAI-compatible APIs (NVIDIA NIM, DeepSeek, Kimi, Qwen, etc) */
    /** Wrapper: construye el RemoteStreamContext y delega a streamManager (versión viva, wave 9) */
    private async _streamFromRemoteApi(
        baseUrl: string,
        apiKey: string,
        model: string,
        fullPrompt: string,
        userPrompt?: string,
        extractedPath?: string,
        includeActiveFile?: boolean,
        tabId?: string,
        connectionTag?: string,
        autoFollowUp?: boolean
    ) {
        if (!this._view) return;
        this._activeAbortController = new AbortController();
        const ctx: RemoteStreamContext = {
            view: this._view,
            abortController: this._activeAbortController,
            lastBotResponse: { text: '' },
            connectionTag,
            autoFollowUp,
            // Wave 036: diagnósticos locales opt-in.
            diagnosticsEnabled: vscode.workspace
                .getConfiguration('giskard-assistant')
                .get<boolean>('diagnostics', false),
            // Wave 038: historial aislable por (modelo, proveedor).
            historyKey: buildTabHistoryKey(
                tabId,
                model,
                connectionTag,
                vscode.workspace
                    .getConfiguration('giskard-assistant')
                    .get<boolean>('isolateHistoryByModel', false)
            ),
            overrides: this._store.getModelOverrides(model),
            maybeAutoTriggerDiff: (u, r, p, f) => maybeAutoTriggerDiff(this._diffCtx(), u, r, p, f),
            clearAbort: () => {
                this._activeAbortController = null;
            },
            getTabHistory: (tid) => this._agentCtx().tabHistory.get(tid || '_main') || [],
            saveTabHistory: (tid, user, assistant) => {
                const key = tid || '_main';
                const maxCtx = getModelMaxContextWindow(model);
                let history = [
                    ...(this._agentCtx().tabHistory.get(key) || []),
                    { role: 'user' as const, content: user },
                    { role: 'assistant' as const, content: assistant }
                ];
                history = trimHistory(history, Math.floor(maxCtx * 0.6));
                if (history.length > 40) history = history.slice(-40);
                this._agentCtx().tabHistory.set(key, history);
            },
            // Wave 019: auto-sanado persistente — el modelo está en el catálogo
            // público pero la cuenta no puede invocarlo. Se bloquea en globalState
            // (no solo se quita del picker): así no reaparece tras recargar ni se
            // reintenta desde pestañas restauradas o el árbol.
            onModelUnavailable: (mdl, reason) => {
                void (async () => {
                    try {
                        await this._store.markModelUnavailable(mdl, reason);
                        EventBus.instance.fire('modelsUpdated');
                        await this.refreshState();
                        console.warn(
                            `[Giskard] Modelo bloqueado para la cuenta (${reason}): ${mdl}`
                        );
                    } catch {
                        /* best-effort — el error visible ya se muestra en el chat */
                    }
                })();
            }
        };
        await streamFromRemoteApi(
            ctx,
            baseUrl,
            apiKey,
            model,
            fullPrompt,
            userPrompt,
            extractedPath,
            includeActiveFile,
            tabId
        );
        this._agentState.lastBotResponse = ctx.lastBotResponse.text;
    }

    private async _streamFromOllamaFallback(
        fullPrompt: string,
        model: string,
        userPrompt?: string,
        extractedPath?: string,
        includeActiveFile?: boolean,
        customOllamaUrl?: string,
        tabId?: string
    ) {
        if (!this._view) return;

        this._activeAbortController = new AbortController();

        const config = vscode.workspace.getConfiguration('giskard-assistant');
        const defaultModel = config.get<string>('defaultModel') || 'qwen3-coder:30b';
        const ollamaBaseUrl =
            customOllamaUrl || config.get<string>('ollamaBaseUrl') || 'http://127.0.0.1:11434';
        const targetModel = model && !model.startsWith('cli:') ? model : defaultModel;

        const ctx: StreamContext = {
            view: this._view,
            abortController: this._activeAbortController,
            lastBotResponse: { text: '' },
            overrides: this._store.getModelOverrides(targetModel)
        };

        try {
            await streamFromOllamaLegacy(ctx, ollamaBaseUrl, fullPrompt, targetModel, tabId, userPrompt);
            this._agentState.lastBotResponse = ctx.lastBotResponse.text;
            clearAgentActivity();
            this._view.webview.postMessage({ type: 'streamComplete', model: targetModel, tabId });
            await maybeAutoTriggerDiff(
                this._diffCtx(),
                userPrompt || fullPrompt,
                this._agentState.lastBotResponse,
                extractedPath,
                includeActiveFile
            );
        } catch (err: any) {
            if (err.name === 'AbortError') {
                const partial = ctx.lastBotResponse.text;
                this._agentState.lastBotResponse = partial;
                clearAgentActivity();
                this._view?.webview.postMessage({
                    type: 'streamAborted',
                    model: targetModel,
                    tabId,
                    partial: partial.trim() ? partial : undefined
                });
                return;
            }
            if (this._view) {
                this._view.webview.postMessage({
                    type: 'streamError',
                    model: targetModel,
                    tabId,
                    error: `❌ Error con el modelo local ${targetModel}: ${err?.message || err}`
                });
            }
        } finally {
            this._activeAbortController = null;
        }
    }

    /** Fase 2: stream a chat completion from Ollama's /api/chat with a structured message history */
    private async _streamOllamaChat(
        messages: ChatMessage[],
        model: string,
        ollamaUrl: string,
        tabId?: string
    ): Promise<string> {
        if (!this._view) return '';
        this._activeAbortController = new AbortController();

        const ctx: StreamContext = {
            view: this._view,
            abortController: this._activeAbortController,
            lastBotResponse: { text: '' },
            overrides: this._store.getModelOverrides(model)
        };
        return await streamOllamaChat(ctx, messages, model, ollamaUrl, tabId);
    }

    /** Fase 2: host-side agent loop for local Ollama models — model → read-only tools → model, with history + budget */
    /**
     * Resuelve la URL de Ollama que sirve el backend giskard-sys consultando
     * GET /policy. Solo devuelve valor cuando el proveedor activo es "ollama".
     * Cacheada 60s para no golpear el conector en cada mensaje.
     * Delegada a streamManager.ts.
     */
    private async _resolveGiskardSysOllama(connectorUrl: string): Promise<string | null> {
        return await resolveGiskardSysOllama(connectorUrl);
    }

    private _setWebviewMessageListener(webview: vscode.Webview) {
        setWebviewMessageListener(webview, this._routerDeps());
    }
}

let _chatTabCounter = 1;

export function createNewChatPanelTab(
    context: vscode.ExtensionContext,
    store: ConnectionStore,
    title?: string
) {
    _chatTabCounter++;
    const panelTitle = title || `GISKARD #${_chatTabCounter}`;
    const panel = vscode.window.createWebviewPanel('giskard-chat-tab', panelTitle, vscode.ViewColumn.Beside, {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [context.extensionUri]
    });

    panel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'giskard.svg');

    const provider = new GiskardChatWebviewProvider(context.extensionUri, store);
    provider.attachPanel(panel);
}
