/**
 * Giskard Assistant VSCode Extension — Adapter: Utils de comandos TreeView
 * Copyright (C) 2025-2026 Giskard Project
 */

/** Wave 111: shape de argumentos de TreeView (nodos con rawData). */
type TreeArg = {
    rawData?: { connectionId?: string | number; id?: string | number; connectionName?: string };
    id?: string | number;
};

/** Extrae un id numérico de un argumento de TreeItem (número, string o {rawData|id}).
 * Los TreeViews pasan shapes distintos según el nodo: normalizamos en un solo lugar. */
export function parseItemId(arg: unknown, preferConnectionId = false): number | null {
    let raw: string | number | undefined;
    if (typeof arg === 'number') {
        raw = arg;
    } else if (typeof arg === 'string') {
        raw = Number(arg);
    } else if (preferConnectionId) {
        raw =
            (arg as TreeArg)?.rawData?.connectionId ?? (arg as TreeArg)?.rawData?.id ?? (arg as TreeArg)?.id;
    } else {
        raw = (arg as TreeArg)?.rawData?.id || (arg as TreeArg)?.id;
    }
    const n = Number(raw);
    if (raw === undefined || raw === null || raw === '' || Number.isNaN(n)) return null;
    return n;
}
