/**
 * Giskard Assistant VSCode Extension — Core: Claves de historial de conversación
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 038: el historial agéntico vivía por PESTAÑA — cambiar de modelo en
 * la misma pestaña le entregaba todo el contexto previo al modelo nuevo
 * (handoff deliberado), pero también fluía lo conversado con la empresa A
 * hacia la empresa B. Con el setting isolateHistoryByModel la clave pasa a
 * (pestana, modelo, proveedor): cada modelo+conexión tiene su hilo.
 */

/** Clave normalizada del historial de una conversación. */
export function buildTabHistoryKey(
    tabId: string | undefined,
    model: string | undefined,
    providerTag: string | undefined,
    isolate: boolean
): string {
    const tab = (tabId && String(tabId).trim()) || '_main';
    if (!isolate) return tab; // continuidad por pestaña (comportamiento histórico)

    const provider =
        String(providerTag || '')
            .trim()
            .toLowerCase() || 'unknown';
    const mdl = String(model || '')
        .trim()
        .toLowerCase() || 'unknown';
    return `${tab}::${mdl}::${provider}`;
}
