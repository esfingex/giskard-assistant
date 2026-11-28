/**
 * Giskard Assistant VSCode Extension — Core: cadena de fallback de modelos
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 122: ante fallo del proveedor (502/timeout/rate-limit), reintentar con
 * el siguiente modelo de la cadena configurada (misma conexión) antes de
 * caer al Ollama local. Helper puro para tests sin host.
 */

/** Parsea el setting 'a, b , c' → ['a', 'b', 'c'] (sin vacíos). */
export function parseChain(raw: string | undefined): string[] {
    return String(raw || '')
        .split(',')
        .map((m) => m.trim())
        .filter(Boolean);
}

/**
 * Siguiente modelo vivo de la cadena: salta el que falló y los marcados
 * como unavailable (wave 019). Devuelve null si no hay a quién reintentar.
 */
export function nextInChain(
    chain: string[],
    failedModel: string,
    isUnavailable: (model: string) => boolean = () => false
): string | null {
    for (const m of chain) {
        if (m === failedModel) continue;
        if (isUnavailable(m)) continue;
        return m;
    }
    return null;
}
