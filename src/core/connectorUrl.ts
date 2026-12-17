/**
 * Giskard Assistant VSCode Extension — Core: URL del conector backend local
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 058: los endpoints REST (/exec, /memory, /list, /llm/stream…) viven en
 * backend local. Antes, si no había conexión giskard, `getConnectorUrl` caía a
 * CUALQUIER conexión activa (p. ej. OpenCode/NVIDIA) y mandaba /exec o
 * /memory a un proveedor externo. Ahora falla cerrado al connectorUrl
 * configurado.
 *
 * Puro (sin vscode): testeable con node:test.
 */

export interface ConnectorLike {
    url: string;
    tag?: string;
    isActive?: boolean;
}

function isGiskard(connection: ConnectorLike): boolean {
    if (!connection || typeof connection.url !== 'string') return false;
    return connection.tag === 'giskard-sys' || /:3500(?:\/|$)/.test(connection.url);
}

function cleanUrl(url: string): string {
    return String(url || '').replace(/\/+$/, '');
}

/** Prioriza giskard activo, luego cualquier giskard, luego el configurado. */
export function selectConnectorUrl(connections: ConnectorLike[], configuredUrl: string): string {
    const list = Array.isArray(connections) ? connections : [];
    const activeGiskard = list.find((c) => isGiskard(c) && c.isActive);
    if (activeGiskard) return cleanUrl(activeGiskard.url);

    const anyGiskard = list.find((c) => isGiskard(c));
    if (anyGiskard) return cleanUrl(anyGiskard.url);

    const fallback = String(configuredUrl || '').trim() || 'http://localhost:3500';
    return cleanUrl(fallback);
}
