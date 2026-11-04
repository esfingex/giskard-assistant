/**
 * Giskard Assistant VSCode Extension — Core API & Backend Client
 * Copyright (C) 2025-2026 Giskard Project
 */

import * as vscode from 'vscode';
import type { ConnectionStore } from './connectionStore';
import { DEFAULT_EXCLUSIONS } from './constants';

/** Mandatory client identifier per Giskard architecture spec */
export const CLIENT_ID = 'vscode-assistant';

// Active ConnectionStore instance (set on extension activation)
let _store: ConnectionStore | null = null;

/** Inject the ConnectionStore so getConnectorUrl() resolves the active profile */
export function setConnectionStore(store: ConnectionStore): void {
    _store = store;
}

/** Returns the active backend URL — from ConnectionStore if set, else VS Code config fallback */
export function getConnectorUrl(): string {
    if (_store) {
        const connections = _store.getAll();
        // Los endpoints REST (/exec, /memory, /list, /llm/stream…) viven en
        // giskard-sys. Antes se devolvía la PRIMERA conexión activa, que podía
        // ser un proveedor remoto (NVIDIA/OpenRouter) y romper todo el backend.
        const giskard = connections.find(
            (c) => c.isActive && (c.tag === 'giskard-sys' || /:3500(?:\/|$)/.test(c.url))
        );
        if (giskard) return giskard.url.replace(/\/$/, '');

        const anyGiskard = connections.find((c) => c.tag === 'giskard-sys' || /:3500(?:\/|$)/.test(c.url));
        if (anyGiskard) return anyGiskard.url.replace(/\/$/, '');

        const active = _store.getActive();
        if (active) return active.url.replace(/\/$/, '');
    }
    const config = vscode.workspace.getConfiguration('giskard-assistant');
    return config.get<string>('connectorUrl') || 'http://localhost:3500';
}

/** Returns the mandatory X-Client-Id header value */
export function getClientId(): string {
    return CLIENT_ID;
}

/** Patrones de exclusión activos: store del proyecto + `files.exclude` + `search.exclude`. */
export function getExclusionPatterns(): string[] {
    const configured = (section: 'files' | 'search'): string[] => {
        try {
            const map = vscode.workspace
                .getConfiguration(section)
                .get<Record<string, unknown>>('exclude', {});
            return Object.entries(map)
                .filter(([, enabled]) => {
                    // Wave 026: los valores objeto de VS Code ({"when": "$(...)"})
                    // también ocultan al usuario — se honran por su clave. El
                    // `when` dinámico no se evalúa: la exclusión aplica
                    // SIEMPRE (fail-safe, dirección hacia el agente).
                    if (enabled === true) return true;
                    return (
                        typeof enabled === 'object' &&
                        enabled !== null &&
                        !Array.isArray(enabled)
                    );
                })
                .map(([pattern]) => pattern);
        } catch {
            return [];
        }
    };
    const base = _store ? _store.getExclusionPatterns() : DEFAULT_EXCLUSIONS;
    return [...new Set([...base, ...configured('files'), ...configured('search')])];
}

/**
 * Returns the X-Client-Token if configured (giskard-sys auth_mode=strict).
 * Configurable via the `giskard-assistant.clientToken` VS Code setting.
 */
export function getClientToken(): string {
    const config = vscode.workspace.getConfiguration('giskard-assistant');
    return config.get<string>('clientToken', '') || '';
}

/**
 * ¿La URL pertenece al backend giskard-sys? Solo ahí se envía el
 * X-Client-Token: antes se inyectaba en TODAS las requests (NVIDIA,
 * OpenRouter, DeepSeek…) y filtraba el secreto a terceros.
 */
function isGiskardBackendUrl(url: string): boolean {
    try {
        const target = new URL(url);
        const connector = new URL(getConnectorUrl());
        if (target.origin === connector.origin) return true;
        const loopback = (host: string) =>
            host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
        return loopback(target.hostname) && loopback(connector.hostname) && target.port === connector.port;
    } catch {
        return false;
    }
}

/** Wrapper fetch with AbortController timeout (default 15s) */
export async function fetchWithTimeout(
    url: string,
    options: RequestInit = {},
    timeoutMs: number = 15000
): Promise<Response> {
    const controller = new AbortController();
    const id = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const headers = new Headers(options.headers);
        if (!headers.has('X-Client-Token') && isGiskardBackendUrl(url)) {
            const token = getClientToken();
            if (token) headers.set('X-Client-Token', token);
        }
        const res = await fetch(url, { ...options, headers, signal: controller.signal });
        return res;
    } finally {
        clearTimeout(id);
    }
}

/** Health check — GET /health with 15s timeout */
export async function checkHealth(baseUrl?: string): Promise<boolean> {
    const url = `${baseUrl || getConnectorUrl()}/health`;
    try {
        const res = await fetchWithTimeout(url, {}, 15000);
        return res.ok;
    } catch {
        return false;
    }
}

/** Reset LLM session context in giskard-sys (clears shared history for the workspace) */
export async function resetSession(): Promise<void> {
    try {
        const wsName = vscode.workspace.workspaceFolders?.[0]?.name || 'default';
        await fetchWithTimeout(
            `${getConnectorUrl()}/llm/reset`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Client-Id': CLIENT_ID },
                body: JSON.stringify({ session_id: wsName })
            },
            15000
        );
    } catch {
        // Silent — reset is best-effort
    }
}

/** Passive workspace list check — GET /workspace/list */
export async function fetchWorkspaceList(): Promise<any> {
    try {
        const res = await fetchWithTimeout(
            `${getConnectorUrl()}/workspace/list`,
            {
                headers: { 'X-Client-Id': CLIENT_ID }
            },
            15000
        );
        return res.json();
    } catch {
        return null;
    }
}

/** Passive wave status check — POST /planning/wave/current */
export async function fetchWaveCurrent(workspacePath: string): Promise<any> {
    try {
        const res = await fetchWithTimeout(
            `${getConnectorUrl()}/planning/wave/current`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Client-Id': CLIENT_ID },
                body: JSON.stringify({ path: workspacePath })
            },
            15000
        );
        return res.json();
    } catch {
        return null;
    }
}

export async function fetchSandboxList<T = unknown>(path: string = '.'): Promise<GiskardResponse<T>> {
    const res = await fetchWithTimeout(`${getConnectorUrl()}/list`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Client-Id': CLIENT_ID },
        body: JSON.stringify({ path, recursive: false })
    });
    return res.json();
}

export async function fetchSandboxRead<T = unknown>(path: string): Promise<GiskardResponse<T>> {
    const res = await fetchWithTimeout(`${getConnectorUrl()}/read`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Client-Id': CLIENT_ID },
        body: JSON.stringify({ path })
    });
    return res.json();
}

/** Dynamically fetches available LLM models according to the connected active profile (giskard-sys, NVIDIA NIM, OpenAI, Ollama) */
import { fetchModelsForProvider } from './providers';

export interface ConnectionModelsGroup {
    connectionId: number;
    connectionName: string;
    connectionTag: string;
    connectionUrl: string;
    models: string[];
}

export async function fetchLlmModelsGrouped(): Promise<ConnectionModelsGroup[]> {
    try {
        if (!_store) return [];
        const list = _store.getAll();
        const activeConnections = list.filter((c) => c.isActive);

        if (activeConnections.length === 0) {
            return [];
        }

        // El catálogo público puede listar modelos que la cuenta no puede
        // invocar (NIM 404 "not found for account"). Ya bloqueados en el store,
        // se excluyen aquí para que no reaparezcan en árbol/picker/settings.
        const unavailable = new Set(_store.getUnavailableModels().map((e) => e.model));

        const groupPromises = activeConnections.map(async (conn) => {
            try {
                const apiKey = conn.id ? (await _store!.getApiKey(conn.id)) || '' : '';
                const providerModels = await fetchModelsForProvider(
                    conn.url,
                    conn.tag,
                    apiKey,
                    conn.type
                ).catch(() => []);
                const models = (providerModels || []).filter((m) => !unavailable.has(m));
                if (models.length > 0) {
                    return {
                        connectionId: conn.id,
                        connectionName: conn.name,
                        connectionTag: conn.tag,
                        connectionUrl: conn.url,
                        models
                    } as ConnectionModelsGroup;
                }
            } catch {
                // Ignore individual connection fetch failures
            }
            return null;
        });

        const results = await Promise.allSettled(groupPromises);
        const groups: ConnectionModelsGroup[] = [];
        results.forEach((r) => {
            if (r.status === 'fulfilled' && r.value) {
                groups.push(r.value);
            }
        });

        return groups;
    } catch {
        return [];
    }
}

export async function fetchLlmModels(): Promise<string[]> {
    const groups = await fetchLlmModelsGrouped();
    const allModels: string[] = [];
    groups.forEach((g) => {
        g.models.forEach((m) => {
            if (!allModels.includes(m)) allModels.push(m);
        });
    });
    return allModels;
}

export async function updateProviderConfig(
    activeProvider: string,
    openaiBaseUrl?: string,
    openaiApiKey?: string
) {
    const res = await fetchWithTimeout(`${getConnectorUrl()}/llm/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Client-Id': CLIENT_ID },
        body: JSON.stringify({
            active_provider: activeProvider,
            openai_base_url: openaiBaseUrl || null,
            openai_api_key: openaiApiKey || null
        })
    });
    return res.json();
}

/** Formas de lista de modelos de los proveedores (OpenAI-compatible, Ollama, giskard-sys). */
export interface ProviderModelsResponse {
    /** OpenAI-compatible (NVIDIA NIM, DeepSeek, Kimi, Qwen, OpenRouter) y giskard-sys */
    data?: Array<{
        id?: string;
        name?: string;
        /** OpenRouter: ventana real del modelo en tokens. */
        context_length?: number;
        supported_parameters?: string[];
    }>;
    /** Ollama /api/tags */
    models?: Array<{ name?: string; id?: string }>;
}

/** Envelope estándar de las respuestas REST de giskard-sys ({success, error, data}). */
export interface GiskardResponse<T = unknown> {
    success: boolean;
    error?: string;
    data?: T;
}

/** Execute a CLI command through the backend server */
export async function execCliCommand(command: string, ...args: string[]): Promise<GiskardResponse<string>> {
    try {
        const res = await fetchWithTimeout(`${getConnectorUrl()}/exec`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Client-Id': CLIENT_ID },
            body: JSON.stringify({ command, args })
        });
        return res.json();
    } catch (err: any) {
        return { success: false, error: err.message };
    }
}
