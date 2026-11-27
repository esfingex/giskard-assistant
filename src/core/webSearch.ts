/**
 * Giskard Assistant VSCode Extension — Core: búsqueda web nativa
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 112: `web_search` y `web_fetch` como tools read-only del loop.
 * Motor: SearXNG LOCAL (podman, puerto 8888) — sin API keys, sin cuotas,
 * agrega Google/Bing/DDG en tu hardware. Configurable con el setting
 * `giskard-assistant.webSearch.searxngUrl`.
 *
 * `web_fetch` trae texto plano de una página (solo http/https; sin SSRF de
 * esquemas peligrosos). El límite de chars lo pone el presupuesto del loop.
 */

import * as vscode from 'vscode';

export interface WebResult {
    title: string;
    url: string;
    snippet: string;
}

const UA =
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

/** URL del SearXNG local desde settings (default: localhost:8888). */
export function searxngUrlFromSettings(): string {
    return vscode.workspace
        .getConfiguration('giskard-assistant')
        .get<string>('webSearch.searxngUrl', 'http://localhost:8888')
        .replace(/\/+$/, '');
}

/** Parsea la respuesta JSON de SearXNG a resultados limpios. */
export function parseSearxngResults(data: unknown, maxResults = 8): WebResult[] {
    const payload = (data ?? {}) as {
        results?: Array<{ title?: unknown; url?: unknown; content?: unknown }>;
    };
    return (payload.results || [])
        .map((r) => ({
            title: String(r.title ?? ''),
            url: String(r.url ?? ''),
            snippet: String(r.content ?? '').slice(0, 300)
        }))
        .filter((r) => r.url)
        .slice(0, maxResults);
}

/** Busca en SearXNG local y devuelve resultados limpios. */
export async function searchWeb(
    query: string,
    opts: { searxngUrl?: string; maxResults?: number } = {}
): Promise<WebResult[]> {
    const q = (query || '').trim();
    if (!q) throw new Error('web_search: query vacía');
    const base = (opts.searxngUrl || searxngUrlFromSettings()).replace(/\/+$/, '');
    const res = await fetch(`${base}/search?q=${encodeURIComponent(q)}&format=json`, {
        headers: { 'User-Agent': UA, Accept: 'application/json' },
        signal: AbortSignal.timeout(15000)
    });
    if (!res.ok) {
        throw new Error(`SearXNG HTTP ${res.status} — ¿contenedor arriba? (podman start searxng)`);
    }
    return parseSearxngResults(await res.json(), opts.maxResults ?? 8);
}

/** Texto plano de una página web (strip HTML), recortado a maxChars. */
export async function fetchPageText(url: string, maxChars = 8000): Promise<string> {
    const target = (url || '').trim();
    if (!/^https?:\/\//i.test(target)) {
        throw new Error('web_fetch: solo http/https');
    }
    const res = await fetch(target, {
        headers: { 'User-Agent': UA, 'Accept-Language': 'es-CL,es;q=0.9' },
        signal: AbortSignal.timeout(20000),
        redirect: 'follow'
    });
    if (!res.ok) throw new Error(`web_fetch HTTP ${res.status}`);
    return stripHtml(await res.text()).slice(0, maxChars);
}

/** Strip HTML → texto plano (entidades comunes + colapso de blancos). */
export function stripHtml(html: string): string {
    return html
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<!--[\s\S]*?-->/g, ' ')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|h[1-6]|li|tr|section|article|table)>/gi, '\n')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/[ \t]+/g, ' ')
        .replace(/\n\s*\n+/g, '\n')
        .trim();
}
