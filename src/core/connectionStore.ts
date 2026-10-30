/**
 * Giskard Assistant VSCode Extension — Core: Connection Store
 * Copyright (C) 2025  Giskard Project — GPL-3.0
 *
 * Manages persistent connection profiles using VS Code's built-in globalState
 * (backed by VS Code's internal SQLite database) and SecretStorage (OS Keychain).
 */

import * as vscode from 'vscode';
import { resolveApiKeyForTag } from './connectionStoreApiKeys';

export interface Connection {
    id: number;
    name: string;
    type: 'local' | 'remote';
    url: string;
    tag: string;
    secretRef: string | null;
    isActive: boolean;
    createdAt: string;
}

export interface McpTool {
    id: string;
    name: string;
    description: string;
    enabled: boolean;
}

export interface McpServer {
    id: number;
    name: string;
    type: 'docker' | 'stdio' | 'url';
    commandOrUrl: string;
    isActive: boolean;
    tools?: McpTool[];
    createdAt: string;
}

/** Modelo que el proveedor rechazó para la cuenta/API key actual (p. ej. NIM 404). */
export interface UnavailableModelEntry {
    model: string;
    reason: string;
    /** ISO timestamp del primer bloqueo (se conserva al re-marcar). */
    at: string;
}

import {
    CONNECTIONS_KEY as STORAGE_KEY,
    MCP_SERVERS_KEY as MCP_STORAGE_KEY,
    EXCLUSION_PATTERNS_KEY as EXCLUSION_STORAGE_KEY,
    MODEL_OVERRIDES_KEY as MODEL_OVERRIDES_STORAGE_KEY,
    INITIALIZED_KEY,
    ACTIVE_CHAT_MODEL_KEY,
    ENABLED_CHAT_MODELS_KEY,
    UNAVAILABLE_CHAT_MODELS_KEY,
    SECRET_REF_PREFIX,
    REMOTE_PROVIDER_TAGS,
    LOCAL_PROVIDER_TAGS,
    DEFAULT_EXCLUSIONS
} from './constants';
import { GISKARD_SYS_DEFAULT_URL } from './providers';
import type { ModelSettings } from './modelCapabilities';
import { DEFAULT_MODEL_SETTINGS } from './modelCapabilities';

// Compat: los consumidores siguen importando estos símbolos desde connectionStore
export { DEFAULT_MODEL_SETTINGS, getModelCapabilities } from './modelCapabilities';
export type { ModelSettings } from './modelCapabilities';

export class ConnectionStore {
    constructor(private readonly context: vscode.ExtensionContext) {}

    async init(): Promise<void> {
        const isInitialized = this.context.globalState.get<boolean>(INITIALIZED_KEY, false);
        if (!isInitialized) {
            const connections = this._getRawList();
            if (connections.length === 0) {
                const defaultConn: Connection = {
                    id: 1,
                    name: 'Backend Local (Default)',
                    type: 'local',
                    url: GISKARD_SYS_DEFAULT_URL,
                    tag: 'giskard-sys',
                    secretRef: null,
                    isActive: true,
                    createdAt: new Date().toISOString()
                };
                await this.context.globalState.update(STORAGE_KEY, [defaultConn]);
            }
            await this.context.globalState.update(INITIALIZED_KEY, true);
        }

        // Seed default local MCP server if empty
        const mcpServers = this.getMcpServers();
        if (mcpServers.length === 0) {
            const wsPath = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || './';
            const defaultMcp: McpServer = {
                id: 1,
                name: 'Servidor MCP Filesystem & Memory',
                type: 'stdio',
                commandOrUrl: `npx -y @modelcontextprotocol/server-filesystem ${wsPath}`,
                isActive: true,
                tools: [
                    {
                        id: 'read_file',
                        name: 'read_file',
                        description: 'Lectura de archivos del workspace',
                        enabled: true
                    },
                    {
                        id: 'write_file',
                        name: 'write_file',
                        description: 'Escritura atómica en workspace',
                        enabled: true
                    },
                    {
                        id: 'search_files',
                        name: 'search_files',
                        description: 'Búsqueda por patrón en workspace',
                        enabled: true
                    },
                    {
                        id: 'directory_tree',
                        name: 'directory_tree',
                        description: 'Árbol recursivo de directorios',
                        enabled: true
                    }
                ],
                createdAt: new Date().toISOString()
            };
            await this.context.globalState.update(MCP_STORAGE_KEY, [defaultMcp]);
        }

        // Reconciliación de arranque: si el modelo activo guardado ya no está
        // habilitado (o quedó bloqueado por un 404), no debe seguir apuntando
        // a un id muerto entre sesiones.
        const activeModel = this.getActiveChatModel();
        if (activeModel && !this.isModelEnabled(activeModel)) {
            await this.context.globalState.update(ACTIVE_CHAT_MODEL_KEY, '');
        }
    }

    private _cachedTokenMap: Map<string, { apiKey: string; url?: string }> = new Map();

    clearTokenCache() {
        this._cachedTokenMap.clear();
    }

    private _getRawList(): Connection[] {
        return this.context.globalState.get<Connection[]>(STORAGE_KEY, []);
    }

    private async _saveRawList(connections: Connection[]): Promise<void> {
        this.clearTokenCache();
        await this.context.globalState.update(STORAGE_KEY, connections);
    }

    /** Return all saved connections, active first */
    getAll(): Connection[] {
        const list = this._getRawList();
        return list.slice().sort((a, b) => (b.isActive ? 1 : 0) - (a.isActive ? 1 : 0));
    }

    /** Get active selected model for Chat */
    getActiveChatModel(): string | undefined {
        return this.context.globalState.get<string>(ACTIVE_CHAT_MODEL_KEY);
    }

    /** Set active selected model for Chat */
    async setActiveChatModel(model: string): Promise<void> {
        await this.context.globalState.update(ACTIVE_CHAT_MODEL_KEY, model);
    }

    /** Get array of multi-selected enabled models for Chat dropdown */
    getEnabledModels(): string[] {
        const raw = this.context.globalState.get<string[]>(ENABLED_CHAT_MODELS_KEY) || [];
        const blocked = new Set(this.getUnavailableModels().map((e) => e.model));
        return raw.filter(
            (m) =>
                typeof m === 'string' &&
                m.trim().length > 0 &&
                m !== '[object Object]' &&
                !blocked.has(m)
        );
    }

    /** Modelos que el proveedor rechazó para la cuenta actual (persistente). */
    getUnavailableModels(): UnavailableModelEntry[] {
        const raw = this.context.globalState.get<UnavailableModelEntry[]>(
            UNAVAILABLE_CHAT_MODELS_KEY,
            []
        );
        if (!Array.isArray(raw)) return [];
        return raw.filter((e) => e && typeof e.model === 'string' && e.model.trim().length > 0);
    }

    isModelUnavailable(modelName: string): boolean {
        return this.getUnavailableModels().some((e) => e.model === modelName);
    }

    /**
     * Bloquea un modelo que el proveedor rechazó para esta cuenta (404).
     * Lo saca de la lista habilitada y limpia el modelo activo si apuntaba a él,
     * para que no se reintente ni reaparezca en el picker tras reiniciar.
     */
    async markModelUnavailable(modelName: string, reason: string): Promise<void> {
        const model = typeof modelName === 'string' ? modelName.trim() : '';
        if (!model) return;

        const current = this.getUnavailableModels();
        const previous = current.find((e) => e.model === model);
        const entries = current.filter((e) => e.model !== model);
        entries.push({
            model,
            reason: reason || 'No disponible para la cuenta/API key actual',
            at: previous?.at || new Date().toISOString()
        });
        await this.context.globalState.update(UNAVAILABLE_CHAT_MODELS_KEY, entries);

        const rawEnabled = this.context.globalState.get<string[]>(ENABLED_CHAT_MODELS_KEY) || [];
        await this.context.globalState.update(
            ENABLED_CHAT_MODELS_KEY,
            rawEnabled.filter((m) => m !== model)
        );

        if (this.getActiveChatModel() === model) {
            await this.context.globalState.update(ACTIVE_CHAT_MODEL_KEY, '');
        }
    }

    /** Desbloquea un modelo (tras renovar la API key o si el proveedor lo reactiva). */
    async clearUnavailableModel(modelName: string): Promise<void> {
        const entries = this.getUnavailableModels().filter((e) => e.model !== modelName);
        await this.context.globalState.update(UNAVAILABLE_CHAT_MODELS_KEY, entries);
    }

    async clearUnavailableModels(): Promise<void> {
        await this.context.globalState.update(UNAVAILABLE_CHAT_MODELS_KEY, []);
    }

    /** Check if a specific model is enabled (Default: FALSE / Disabled) */
    isModelEnabled(modelName: string): boolean {
        const list = this.getEnabledModels();
        return list.includes(modelName);
    }

    /** Toggle multi-selected enabled state for a model */
    async toggleModelEnabled(modelName: string): Promise<boolean> {
        // Un modelo bloqueado no se puede habilitar: primero hay que desbloquearlo
        // explícitamente (comando "Reactivar modelos no disponibles").
        if (this.isModelUnavailable(modelName)) return false;
        const current = this.getEnabledModels();
        const list = [...current];
        const index = list.indexOf(modelName);
        let newState: boolean;
        if (index >= 0) {
            list.splice(index, 1);
            newState = false;
        } else {
            list.push(modelName);
            newState = true;
        }

        await this.context.globalState.update(ENABLED_CHAT_MODELS_KEY, list);
        return newState;
    }

    /** Remove a model from enabled list and purge its saved settings */
    async removeEnabledModel(modelName: string): Promise<void> {
        const current = this.getEnabledModels();
        const list = current.filter((m) => m !== modelName);
        await this.context.globalState.update(ENABLED_CHAT_MODELS_KEY, list);
        await this.removeModelOverrides(modelName);
    }

    /** Bulk-set the enabled models list (replaces any existing list) */
    setEnabledModels(models: string[]): void {
        const blocked = new Set(this.getUnavailableModels().map((e) => e.model));
        const clean = models
            .map((m) => (typeof m === 'string' ? m.trim() : ''))
            .filter((m) => Boolean(m) && !blocked.has(m));
        // Use synchronous update pattern — globalState.update is async but fire-and-forget is safe here
        void this.context.globalState.update(ENABLED_CHAT_MODELS_KEY, clean);
    }

    /** Add a new connection profile */
    async addConnection(
        name: string,
        type: 'local' | 'remote',
        url: string,
        tag: string,
        apiKey?: string
    ): Promise<number> {
        let secretRef: string | null = null;
        if (apiKey && apiKey.trim()) {
            secretRef = `${SECRET_REF_PREFIX}${Date.now()}_token`;
            await this.context.secrets.store(secretRef, apiKey.trim());
        }

        const list = this._getRawList();
        // Deactivate previous connections so the newly created profile becomes the active one
        list.forEach((c) => (c.isActive = false));

        const newId = Date.now();
        const newConn: Connection = {
            id: newId,
            name: name.trim(),
            type,
            url: url.trim().replace(/\/$/, ''),
            tag: tag.trim(),
            secretRef,
            isActive: true,
            createdAt: new Date().toISOString()
        };

        list.push(newConn);
        await this._saveRawList(list);
        return newId;
    }

    /** Retrieve stored API key secret for a connection */
    async getApiKey(id: number): Promise<string | undefined> {
        const list = this._getRawList();
        const conn = list.find((c) => c.id === id);
        if (conn && conn.secretRef) {
            return await this.context.secrets.get(conn.secretRef);
        }
        return undefined;
    }

    /** Save or update API key secret for a connection */
    async saveApiKey(id: number, apiKey: string): Promise<void> {
        const list = this._getRawList();
        const conn = list.find((c) => c.id === id);
        if (!conn) return;
        if (!conn.secretRef) {
            conn.secretRef = `${SECRET_REF_PREFIX}${id}_token`;
        }
        await this.context.secrets.store(conn.secretRef, apiKey.trim());
        // Clear provider model caches so next fetch picks up the new key's available models
        try {
            const { clearNvidiaModelCache } = await import('./providers/nvidiaProvider');
            clearNvidiaModelCache();
        } catch {}
        await this._saveRawList(list);
    }

    /** Remove a connection profile and its stored secret */
    async removeConnection(id: number): Promise<void> {
        let list = this._getRawList();
        const target = list.find((c) => c.id === id);
        if (!target) return;

        if (target.secretRef) {
            try {
                await this.context.secrets.delete(target.secretRef);
            } catch {}
        }

        const wasActive = target.isActive;
        list = list.filter((c) => c.id !== id);

        // If removed connection was active, activate the first remaining connection
        if (wasActive && list.length > 0) {
            list[0].isActive = true;
        }

        if (list.length === 0) {
            await this.context.globalState.update(ENABLED_CHAT_MODELS_KEY, []);
        }

        await this._saveRawList(list);
    }

    /** Toggle active state for a connection profile (allows multiple active profiles) */
    async toggleActive(id: number): Promise<void> {
        const list = this._getRawList();
        const conn = list.find((c) => c.id === id);
        if (conn) {
            conn.isActive = !conn.isActive;
            await this._saveRawList(list);
        }
    }

    /** Mark or toggle a connection as active */
    async setActive(id: number): Promise<void> {
        await this.toggleActive(id);
    }

    /** Get active remote connection profile */
    getActiveRemote(): Connection | null {
        const list = this._getRawList();
        return (
            list.find(
                (c) =>
                    c.isActive &&
                    (c.type === 'remote' || REMOTE_PROVIDER_TAGS.includes(c.tag))
            ) || null
        );
    }

    /** Get active local connection profile (giskard-sys or ollama) */
    getActiveLocal(): Connection | null {
        const list = this._getRawList();
        return (
            list.find(
                (c) => c.isActive && (c.type === 'local' || LOCAL_PROVIDER_TAGS.includes(c.tag))
            ) || null
        );
    }

    /** Get the primary active connection, or null */
    getActive(): Connection | null {
        const list = this._getRawList();
        const active = list.find((c) => c.isActive);
        if (active) return active;
        if (list.length > 0) return list[0];
        return null;
    }

    /** Find connection profile by exact provider tag (e.g. 'nvidia', 'openai', 'deepseek', 'openrouter', 'giskard-sys', 'ollama') */
    getConnectionByTag(tag: string): Connection | null {
        const cleanTag = (tag || '').toLowerCase().trim();
        if (!cleanTag) return null;
        const list = this._getRawList();
        return list.find((c) => (c.tag || '').toLowerCase().trim() === cleanTag) || null;
    }

    /** Robust API key lookup with session RAM cache: tries exact tag match, active connection, then any saved secret in SecretStorage */
    async getAnyRemoteApiKey(
        providerTag?: string
    ): Promise<{ apiKey: string; url?: string } | null> {
        return await resolveApiKeyForTag(
            this._getRawList(),
            this.getActive(),
            this.context.secrets,
            this._cachedTokenMap,
            providerTag
        );
    }

    /** Retrieve the API token for the active connection, if any */
    async getActiveToken(): Promise<string | null> {
        const active = this.getActive();
        if (!active || !active.secretRef) return null;
        return (await this.context.secrets.get(active.secretRef)) || null;
    }

    // ── MCP Server Storage ───────────────────────────────────────────────────

    getMcpServers(): McpServer[] {
        return this.context.globalState.get<McpServer[]>(MCP_STORAGE_KEY, []);
    }

    async addMcpServer(
        name: string,
        type: 'docker' | 'stdio' | 'url',
        commandOrUrl: string
    ): Promise<number> {
        const list = this.getMcpServers();
        const newId = Date.now();
        const newMcp: McpServer = {
            id: newId,
            name: name.trim(),
            type,
            commandOrUrl: commandOrUrl.trim(),
            isActive: true,
            createdAt: new Date().toISOString()
        };
        list.push(newMcp);
        await this.context.globalState.update(MCP_STORAGE_KEY, list);
        return newId;
    }

    async removeMcpServer(id: number): Promise<void> {
        const list = this.getMcpServers().filter((s) => s.id !== id);
        await this.context.globalState.update(MCP_STORAGE_KEY, list);
    }

    async toggleMcpServer(id: number): Promise<boolean> {
        const list = [...this.getMcpServers()];
        const target = list.find((s) => s.id === id);
        let newState = false;
        if (target) {
            target.isActive = !target.isActive;
            newState = target.isActive;
            await this.context.globalState.update(MCP_STORAGE_KEY, list);
        }
        return newState;
    }

    async updateMcpTools(id: number, tools: McpTool[]): Promise<void> {
        const list = this.getMcpServers();
        const target = list.find((s) => s.id === id);
        if (target) {
            target.tools = tools;
            await this.context.globalState.update(MCP_STORAGE_KEY, list);
        }
    }

    async toggleMcpTool(serverId: number, toolId: string): Promise<boolean> {
        const list = [...this.getMcpServers()];
        const target = list.find((s) => s.id === serverId);
        let newState = false;
        if (target && target.tools) {
            const tool = target.tools.find((t) => t.id === toolId || t.name === toolId);
            if (tool) {
                tool.enabled = tool.enabled === false ? true : false;
                newState = tool.enabled;
                await this.context.globalState.update(MCP_STORAGE_KEY, list);
            }
        }
        return newState;
    }

    // ── Exclusion Patterns Storage ─────────────────────────────────────────────

    getExclusionPatterns(): string[] {
        return this.context.globalState.get<string[]>(EXCLUSION_STORAGE_KEY, DEFAULT_EXCLUSIONS);
    }

    async saveExclusionPatterns(patterns: string[]): Promise<void> {
        const clean = patterns
            .map((p) =>
                p
                    .trim()
                    .replace(/^\*\*\//, '')
                    .replace(/\/$/, '')
            )
            .filter(Boolean);
        await this.context.globalState.update(EXCLUSION_STORAGE_KEY, clean);
    }

    // ── Model Overrides Storage ─────────────────────────────────────────────

    getModelOverrides(modelName: string): ModelSettings {
        const allMap = this.context.globalState.get<Record<string, ModelSettings>>(
            MODEL_OVERRIDES_STORAGE_KEY,
            {}
        );
        return allMap[modelName] || { ...DEFAULT_MODEL_SETTINGS };
    }

    async saveModelOverrides(modelName: string, settings: Partial<ModelSettings>): Promise<void> {
        const allMap = this.context.globalState.get<Record<string, ModelSettings>>(
            MODEL_OVERRIDES_STORAGE_KEY,
            {}
        );
        const current = allMap[modelName] || { ...DEFAULT_MODEL_SETTINGS };
        allMap[modelName] = { ...current, ...settings };
        await this.context.globalState.update(MODEL_OVERRIDES_STORAGE_KEY, allMap);
    }

    /** Delete stored hyperparameter overrides for a specific model name */
    async removeModelOverrides(modelName: string): Promise<void> {
        const allMap = this.context.globalState.get<Record<string, ModelSettings>>(
            MODEL_OVERRIDES_STORAGE_KEY,
            {}
        );
        if (allMap[modelName]) {
            delete allMap[modelName];
            await this.context.globalState.update(MODEL_OVERRIDES_STORAGE_KEY, allMap);
        }
    }

    dispose(): void {
        // No teardown needed for globalState
    }
}
