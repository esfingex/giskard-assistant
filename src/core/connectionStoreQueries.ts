/**
 * Giskard Assistant VSCode Extension — Core: Consultas de conexiones
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 061: extraído de connectionStore.ts para mantener la clase bajo 500
 * líneas. Funciones puras sobre la lista de conexiones.
 */

import type { Connection } from './connectionStoreTypes';
import { LOCAL_PROVIDER_TAGS, REMOTE_PROVIDER_TAGS } from './constants';

export function findActiveRemote(connections: Connection[]): Connection | null {
    return (
        connections.find(
            (c) => c.isActive && (c.type === 'remote' || REMOTE_PROVIDER_TAGS.includes(c.tag))
        ) || null
    );
}

export function findActiveLocal(connections: Connection[]): Connection | null {
    return (
        connections.find((c) => c.isActive && (c.type === 'local' || LOCAL_PROVIDER_TAGS.includes(c.tag))) ||
        null
    );
}
