/**
 * Giskard Assistant VSCode Extension — Core: Tipos del Connection Store
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 061: extraído de connectionStore.ts para mantener el archivo por
 * debajo de 500 líneas. Solo tipos; sin lógica.
 */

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
    /** Wave 115 (patrón OpenCode mcp/stdio.ts): entorno extra del proceso. */
    env?: Record<string, string>;
    createdAt: string;
}

/** Modelo que el proveedor rechazó para la cuenta/API key actual (p. ej. NIM 404). */
export interface UnavailableModelEntry {
    model: string;
    reason: string;
    /** ISO timestamp del primer bloqueo (se conserva al re-marcar). */
    at: string;
}
