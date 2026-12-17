/**
 * Giskard Assistant VSCode Extension — Shared Webview Message Contract
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Single source of truth for every postMessage type exchanged between the
 * TypeScript extension host and the vanilla-JS webview. Adding a new message
 * type here breaks neither side; forgetting to update both sides breaks loudly.
 */

// ── TS → Webview (extension host pushes state / stream data down) ────────────

export interface SetEnabledModelsMessage {
    type: 'setEnabledModels';
    enabledModels: string[];
}

export interface ExclusionPatternsLoadedMessage {
    type: 'exclusionPatternsLoaded';
    patterns: string[];
}

export interface InjectCodeSnippetMessage {
    type: 'injectCodeSnippet';
    contextBlock: {
        relativePath: string;
        startLine: number;
        endLine: number;
        code: string;
        lang: string;
    };
}

export interface ConnectionsLoadedMessage {
    type: 'connectionsLoaded';
    connections: unknown[]; // Connection[]
}

export interface ConnectionErrorMessage {
    type: 'connectionError';
    error: string;
}

export interface ConnectionTestedMessage {
    type: 'connectionTested';
    ok: boolean;
    status?: number;
    ms?: number;
    error?: string;
}

export interface ModelsListMessage {
    type: 'modelsList';
    models?: string[];
    enabledModels?: string[];
    groups?: unknown[]; // ConnectionModelsGroup[]
    localModels?: string[];
    activeTag?: string;
    activeName?: string;
    currentUrl?: string;
    /** Modo activo: backend local, conexión remota activa (NIM/DeepSeek/Kimi…) u Ollama directo */
    connectionMode?: 'giskardSysActive' | 'remoteActive' | 'ollamaDirect';
    /** Tag de la conexión remota activa, para el badge del chat (ej. "nvidia") */
    connectionTag?: string;
}

/** Modo de permisos de las tools del agente (sandbox/ approvals) */
export interface ToolPermissionModeMessage {
    type: 'toolPermissionMode';
    mode: 'ask' | 'auto';
}

/** Wave 065: estado completo de permisos para la tuerca del chat. */
export interface PermissionSettingsMessage {
    type: 'permissionSettings';
    /** Wave 078: false = Restricted Mode, las escrituras están bloqueadas. */
    trusted?: boolean;
    toolPermissions: 'ask' | 'auto';
    workspaceSandbox: boolean;
    toolApprovalTimeout: number;
    allowedWriteRoots: string[];
    /** Wave 066: true cuando la respuesta viene de un guardado explícito. */
    saved?: boolean;
}

export interface PermissionSettingsErrorMessage {
    type: 'permissionSettingsError';
    error: string;
}

/** Presupuesto anti-bucle del webview: rondas y tokens por turno */
export interface ToolLoopLimitsMessage {
    type: 'toolLoopLimits';
    maxRounds: number;
    /** Tokens disponibles para el contexto acumulado de tools en cada ronda. */
    contextTokens?: number;
}

export interface SettingsErrorMessage {
    type: 'settingsError';
    error: string;
}

export interface ActionResultMessage {
    type: 'actionResult';
    text: string;
}

export interface StreamTokenMessage {
    type: 'streamToken';
    token: string;
    model?: string;
    tabId?: string;
}

export interface StreamCompleteMessage {
    type: 'streamComplete';
    model?: string;
    tabId?: string;
    /** true: el agente host-side ya ejecutó los tool calls — el webview NO debe re-dispatcharlos */
    hostManaged?: boolean;
}

export interface StreamErrorMessage {
    type: 'streamError';
    model?: string;
    tabId?: string;
    error: string;
}

/** Cancelación del usuario: no es un error y conserva la respuesta parcial. */
export interface StreamAbortedMessage {
    type: 'streamAborted';
    model?: string;
    tabId?: string;
    /** Respuesta visible acumulada antes del abort (sin bloque <think>). */
    partial?: string;
}

export interface StreamStatusMessage {
    type: 'streamStatus';
    phase: 'connecting' | 'connected' | 'done';
    isLocal?: boolean;
    provider?: string;
    model?: string;
    tabId?: string;
}

/**
 * El host cambió de modelo porque el solicitado está bloqueado (404 de cuenta).
 * El webview debe actualizar su modelo activo y avisar sin romper el stream.
 */
export interface ModelFallbackMessage {
    type: 'modelFallback';
    from: string;
    to: string;
    reason?: string;
    tabId?: string;
}

export interface OfflineModeMessage {
    type: 'offlineMode';
    active: boolean;
}

export interface HandoffMessage {
    type: 'handoff';
    skill?: string;
    message?: string;
}

export interface McpServersLoadedMessage {
    type: 'mcpServersLoaded';
    servers?: unknown[]; // McpServer[] (extension.ts tree-refresh sends it empty; JS re-fetches)
}

export interface McpTestedMessage {
    type: 'mcpTested';
    ok: boolean;
    ms?: number;
    error?: string;
}

export interface SmitherySearchResultsMessage {
    type: 'smitherySearchResults';
    query: string;
    results?: unknown[];
    error?: string;
}

export interface ClearMessagesMessage {
    type: 'clearMessages';
}

export interface SelectThemeMessage {
    type: 'selectTheme';
    theme: string;
}

export interface ChatHistoryRestoredMessage {
    type: 'chatHistoryRestored';
    tabs: unknown[];
}

export interface ContextClearedMessage {
    type: 'contextCleared';
}

export interface ToolReadFileResultMessage {
    type: 'toolReadFileResult';
    id: number;
    path: string;
    content?: string;
    error?: string;
    /** Wave 057: metadata de la ventana leída. */
    startLine?: number;
    endLine?: number;
    totalLines?: number;
    truncated?: boolean;
    nextStart?: number;
}

export interface ToolListDirResultMessage {
    type: 'toolListDirResult';
    id: number;
    path: string;
    listing?: string;
    error?: string;
}

/** Wave 088: resultado de una tool MCP invocada desde el chat. */
export interface ToolMcpResultMessage {
    type: 'toolMcpResult';
    id: number;
    tool: string;
    server?: string;
    output?: string;
    error?: string;
}

export interface ToolWriteFileResultMessage {
    type: 'toolWriteFileResult';
    id: number;
    success: boolean;
    path?: string;
    mode?: 'new' | 'overwrite';
    error?: string;
}

export interface ToolEditFileResultMessage {
    type: 'toolEditFileResult';
    id: number;
    path: string;
    success?: boolean;
    /** Cantidad de reemplazos aplicados (1, o N con replaceAll). */
    count?: number;
    mode?: 'replace';
    error?: string;
}

/** Wave 039/041: publica el modo de historial y el timeout de aprobación al webview. */
export interface ChatConfigMessage {
    type: 'chatConfig';
    isolateHistoryByModel: boolean;
    /** Wave 043: segundos antes del auto-descarte de tarjetas de aprobación (0 = sin límite). */
    toolApprovalTimeout: number;
}

export interface ToolExecResultMessage {
    type: 'toolExecResult';
    id: number;
    output?: string;
    error?: string;
    /** Wave 062: comando original para el feedback al modelo. */
    command?: string;
}

/** Wave 100/104: resultado del chequeo (diagnósticos del editor o comando). */
export interface ToolCheckResultMessage {
    type: 'toolCheckResult';
    id: number;
    ok: boolean;
    label?: string;
    targetPath?: string;
    /** De dónde salió el veredicto. */
    source?: 'diagnostics' | 'command';
    diagnostics?: Array<{
        file: string;
        line: number;
        column: number;
        severity: 'error' | 'warning' | 'info' | 'hint';
        message: string;
        source?: string;
    }>;
    output?: string;
    error?: string;
}

/** Wave 100: auto-chequeo tras escribir (setting autoCheckAfterWrite). */
export interface ToolCheckConfigMessage {
    type: 'toolCheckConfig';
    autoCheck: boolean;
}

export interface ToolSearchResultMessage {
    type: 'toolSearchResult';
    id: number;
    query?: string;
    files?: string[];
    error?: string;
}

export interface ToolWebSearchResultMessage {
    type: 'toolWebSearchResult';
    id: number;
    query?: string;
    output?: string;
    error?: string;
}

export interface ToolWebFetchResultMessage {
    type: 'toolWebFetchResult';
    id: number;
    url?: string;
    output?: string;
    error?: string;
}

export interface ToolGlobResultMessage {
    type: 'toolGlobResult';
    id: number;
    pattern?: string;
    files?: string[];
    error?: string;
}

/** Union of all messages the extension host may push down to the webview. */
export type HostToWebviewMessage =
    | SetEnabledModelsMessage
    | ExclusionPatternsLoadedMessage
    | InjectCodeSnippetMessage
    | ConnectionsLoadedMessage
    | ConnectionErrorMessage
    | ConnectionTestedMessage
    | ModelsListMessage
    | ToolPermissionModeMessage
    | PermissionSettingsMessage
    | PermissionSettingsErrorMessage
    | ToolLoopLimitsMessage
    | SettingsErrorMessage
    | ActionResultMessage
    | StreamTokenMessage
    | StreamCompleteMessage
    | StreamErrorMessage
    | StreamAbortedMessage
    | StreamStatusMessage
    | ModelFallbackMessage
    | OfflineModeMessage
    | HandoffMessage
    | McpServersLoadedMessage
    | McpTestedMessage
    | SmitherySearchResultsMessage
    | ClearMessagesMessage
    | SelectThemeMessage
    | ChatHistoryRestoredMessage
    | ChatConfigMessage
    | ContextClearedMessage
    | ToolReadFileResultMessage
    | ToolListDirResultMessage
    | ToolWriteFileResultMessage
    | ToolEditFileResultMessage
    | ToolExecResultMessage
    | ToolCheckResultMessage
    | ToolCheckConfigMessage
    | ToolSearchResultMessage
    | ToolGlobResultMessage
    | ToolWebSearchResultMessage
    | ToolWebFetchResultMessage
    | ToolMcpResultMessage;

export type { WebviewToHostMessage } from './webviewContractToHost';
