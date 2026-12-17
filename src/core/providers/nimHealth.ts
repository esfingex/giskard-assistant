/**
 * Giskard Assistant VSCode Extension — Core: salud NIM vía backend
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 126: "listed ≠ alive" (2026-11-27: catálogo 30, probes 13 ok, los
 * grandes 502). El backend backend local hace probes REALES (/nim/status con
 * X-Client-Id); la extensión filtra el picker con esa verdad en vez de
 * ofrecer modelos muertos. Fail-soft: sin backend, lista completa (el
 * comportamiento previo — wave 019 sigue cubriendo el 404 en chat).
 */

export interface NimHealthEntry {
    id?: string;
    status?: string;
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** Muertos según el backend: ids con status 'error' (probes reales). */
export function deadFromHealth(health: NimHealthEntry[]): Set<string> {
    const dead = new Set<string>();
    for (const m of health || []) {
        if (m?.id && m.status === 'error') dead.add(m.id);
    }
    return dead;
}

/** Aplica la salud: devuelve solo los vivos (fail-soft ante lista vacía). */
export function filterAliveByHealth(models: string[], health: NimHealthEntry[]): string[] {
    const dead = deadFromHealth(health);
    if (dead.size === 0) return models;
    return models.filter((id) => !dead.has(id));
}

/** Pide la salud al backend (5s); sin backend → null (no filtrar). */
export async function fetchNimHealth(
    connectorUrl: string,
    clientId: string,
    fetchImpl: FetchLike = fetch
): Promise<NimHealthEntry[] | null> {
    try {
        const res = await fetchImpl(`${connectorUrl.replace(/\/+$/, '')}/nim/status`, {
            headers: { 'X-Client-Id': clientId },
            signal: AbortSignal.timeout(5000)
        });
        if (!res.ok) return null;
        const json = (await res.json()) as { data?: { models?: NimHealthEntry[] } };
        return json?.data?.models || [];
    } catch {
        return null;
    }
}
