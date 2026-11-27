/**
 * Giskard Assistant VSCode Extension — Core: Contrato Webview → Host
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 061: extraído de webviewContract.ts. Solo tipos de las acciones que el
 * webview manda al extension host; la unión se re-exporta desde el contrato
 * principal para no mover call-sites.
 */

// ── Webview → TS (user actions bubble up) ────────────────────────────────────

export interface SendPromptMessage {
    type: 'sendPrompt';
    /** Wave 086: id estable del chat (cassettes del harness). */
    chatId?: string;
    prompt: string;
    model?: string;
    tabId?: string;
    includeActiveFile?: boolean;
    contextType?: string;
    /** true = re-prompt automático del bucle de tools (no resetea caps ni historial de contexto) */
    autoFollowUp?: boolean;
    /** Estado del checkbox (ui legacy del webview; no afecta el routing) */
    checked?: boolean;
}

export interface StopGenerationMessage {
    type: 'stopGeneration';
}

export interface OpenSettingsMessage {
    type: 'openSettings';
}

export interface LoadConnectionsMessage {
    type: 'loadConnections';
}

export interface AddConnectionMessage {
    type: 'addConnection';
    name: string;
    connType: 'local' | 'remote';
    url: string;
    tag: string;
    apiKey?: string;
}

export interface RemoveConnectionMessage {
    type: 'removeConnection';
    id: number;
}

export interface ResetConnectionsMessage {
    type: 'resetConnections';
}

export interface ActivateConnectionMessage {
    type: 'activateConnection';
    id: number;
}

export interface TestConnectionUrlMessage {
    type: 'testConnectionUrl';
    url: string;
    tag?: string;
    apiKey?: string;
}

export interface WebviewReadyMessage {
    type: 'webviewReady';
}

export interface CreateNewChatTabMessage {
    type: 'createNewChatTab';
}

export interface FetchModelsMessage {
    type: 'fetchModels';
}

export interface GetModelsMessage {
    type: 'getModels';
}

export interface ModelChangedMessage {
    type: 'modelChanged';
    model: string;
    tabId?: string;
}

export interface SaveSettingsMessage {
    type: 'saveSettings';
    provider: string;
    baseUrl?: string;
    apiKey?: string;
}

export interface GetPermissionSettingsMessage {
    type: 'getPermissionSettings';
}

export interface SavePermissionSettingsMessage {
    type: 'savePermissionSettings';
    toolPermissions: 'ask' | 'auto';
    workspaceSandbox: boolean;
    toolApprovalTimeout: number;
    allowedWriteRoots: string[];
}

export interface ClearContextMessage {
    type: 'clearContext';
}

export interface GetExclusionPatternsMessage {
    type: 'getExclusionPatterns';
}

export interface SaveExclusionPatternsMessage {
    type: 'saveExclusionPatterns';
    patterns: string[];
}

export interface ActionBtnMessage {
    type: 'actionBtn';
    action: string;
    data?: unknown;
}

export interface OpenFileMessage {
    type: 'openFile';
    /** El webview envía relativePath; el router acepta también path (legacy) */
    relativePath?: string;
    path?: string;
}

export interface OpenDiffMessage {
    type: 'openDiff';
    code: string;
    filePath?: string;
}

export interface LoadMcpServersMessage {
    type: 'loadMcpServers';
}

export interface AddMcpServerMessage {
    type: 'addMcpServer';
    name: string;
    serverType: 'docker' | 'stdio' | 'url';
    commandOrUrl: string;
}

export interface RemoveMcpServerMessage {
    type: 'removeMcpServer';
    id: number;
}

export interface ToggleMcpServerMessage {
    type: 'toggleMcpServer';
    id: number;
}

export interface ToggleMcpToolMessage {
    type: 'toggleMcpTool';
    serverId: number;
    toolId: string;
}

export interface DiscoverMcpToolsMessage {
    type: 'discoverMcpTools';
    serverId: number;
}

export interface TestMcpServerMessage {
    type: 'testMcpServer';
    id: number;
    serverType: 'docker' | 'stdio' | 'url';
    commandOrUrl: string;
}

export interface SearchSmitheryMessage {
    type: 'searchSmithery';
    query: string;
}

/** Tool call bridge messages (read-only + exec with approval) */
export interface ToolReadFileMessage {
    type: 'toolReadFile';
    path: string;
    id: number;
    /** Wave 057: ventana opcional 1-based (inclusive). */
    startLine?: number;
    endLine?: number;
}

export interface ToolWriteFileMessage {
    type: 'toolWriteFile';
    path: string;
    content: string;
    id: number;
    approved?: boolean;
}

export interface ToolEditFileMessage {
    type: 'toolEditFile';
    path: string;
    oldText: string;
    newText: string;
    replaceAll?: boolean;
    id: number;
}

/** Wave 044: evento de auditoría del webview (tarjetas, descartes, cortes) → canal persistente del host. */
export interface DiagEventMessage {
    type: 'diagEvent';
    event: 'info' | 'error';
    detail: string;
    model?: string;
}

export interface ToolListDirMessage {
    type: 'toolListDir';
    path: string;
    id: number;
}

export interface ToolSearchMessage {
    type: 'toolSearch';
    query: string;
    id: number;
}

export interface ToolWebSearchMessage {
    type: 'toolWebSearch';
    query: string;
    id: number;
}

export interface ToolWebFetchMessage {
    type: 'toolWebFetch';
    url: string;
    id: number;
}

export interface ToolGlobMessage {
    type: 'toolGlob';
    pattern: string;
    id: number;
}

export interface ToolExecMessage {
    type: 'toolExec';
    command: string;
    id: number;
    args?: string[];
    approved?: boolean;
}

/** Wave 100: chequeo del proyecto (lint/compile) pedido por el modelo o auto. */
export interface ToolCheckMessage {
    type: 'toolCheck';
    id: number;
    path?: string;
}

/** Wave 104: abrir un diagnóstico en el editor (tarjeta clickeable). */
export interface OpenDiagnosticMessage {
    type: 'openDiagnostic';
    path: string;
    line?: number;
    column?: number;
}

export interface ApprovePlanMessage {
    type: 'approvePlan';
    plan: string;
    model?: string;
    tabId?: string;
}

export interface SaveChatHistoryMessage {
    type: 'saveChatHistory';
    tabs: unknown[];
}

export interface RestoreChatHistoryMessage {
    type: 'restoreChatHistory';
    tabId: string;
}

export interface CompressMemoryMessage {
    type: 'compressMemory';
    /** Texto del historial a comprimir (campo real del webview) */
    history: string;
}

export interface RunGraphifyMessage {
    type: 'runGraphify';
}

export interface FetchSkillsMessage {
    type: 'fetchSkills';
}

export interface CopyToClipboardMessage {
    type: 'copyToClipboard';
    text: string;
}

/** Union of all messages the webview may bubble up to the extension host. */
export type WebviewToHostMessage =
    /** Wave 078: la tuerca pide habilitar Workspace Trust. */
    | { type: 'requestWorkspaceTrust' }
    | SendPromptMessage
    | StopGenerationMessage
    | OpenSettingsMessage
    | LoadConnectionsMessage
    | AddConnectionMessage
    | RemoveConnectionMessage
    | ResetConnectionsMessage
    | ActivateConnectionMessage
    | TestConnectionUrlMessage
    | WebviewReadyMessage
    | CreateNewChatTabMessage
    | FetchModelsMessage
    | GetModelsMessage
    | ModelChangedMessage
    | SaveSettingsMessage
    | GetPermissionSettingsMessage
    | SavePermissionSettingsMessage
    | ClearContextMessage
    | GetExclusionPatternsMessage
    | SaveExclusionPatternsMessage
    | ActionBtnMessage
    | OpenFileMessage
    | OpenDiffMessage
    | LoadMcpServersMessage
    | AddMcpServerMessage
    | RemoveMcpServerMessage
    | ToggleMcpServerMessage
    | ToggleMcpToolMessage
    | DiscoverMcpToolsMessage
    | TestMcpServerMessage
    | SearchSmitheryMessage
    | ToolReadFileMessage
    | ToolWriteFileMessage
    | ToolEditFileMessage
    | DiagEventMessage
    | ToolListDirMessage
    | ToolSearchMessage
    | ToolGlobMessage
    | ToolWebSearchMessage
    | ToolWebFetchMessage
    | ToolExecMessage
    | ToolCheckMessage
    | OpenDiagnosticMessage
    | ApprovePlanMessage
    | SaveChatHistoryMessage
    | RestoreChatHistoryMessage
    | CompressMemoryMessage
    | RunGraphifyMessage
    | FetchSkillsMessage
    | CopyToClipboardMessage
    | { type: 'chatDeleted'; chatId?: string }
    /** Wave 095: traer el chat al frente (el harness lo pierde cuando se abre un archivo). */
    | { type: 'focusChat' }
    /** Wave 096: abrir el chat como pestaña de editor (harness). */
    | { type: 'openChatPanel' }
    | { type: 'toolMcpCall'; tool: string; args?: Record<string, unknown>; id: number };
