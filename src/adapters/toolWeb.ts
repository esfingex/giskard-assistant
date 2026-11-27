/**
 * Giskard Assistant VSCode Extension — Adapter: tools web nativas (host-side)
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 112/113: web_search (SearXNG local) y web_fetch. Célula propia para
 * mantener toolHandlers.ts bajo el gate de 500 líneas.
 */

import * as vscode from 'vscode';
import { errMsg } from '../core/errMsg';
import { fetchPageText, searchWeb, searxngUrlFromSettings } from '../core/webSearch';

/** Wave 112: web_search contra SearXNG local (host-side, resultado al webview) */
export async function handleToolWebSearch(view: vscode.WebviewView | undefined, query: string, id: number) {
    if (!view) return;
    try {
        const results = await searchWeb(query || '', {
            maxResults: 8,
            searxngUrl: searxngUrlFromSettings()
        });
        const out = results.map((r) => `• ${r.title}\n  ${r.url}\n  ${r.snippet}`).join('\n\n');
        view.webview.postMessage({
            type: 'toolWebSearchResult',
            id,
            query,
            output: out || '(sin resultados)'
        });
    } catch (err: unknown) {
        view.webview.postMessage({ type: 'toolWebSearchResult', id, error: errMsg(err), query });
    }
}

/** Wave 112: web_fetch — texto plano de una página (host-side) */
export async function handleToolWebFetch(view: vscode.WebviewView | undefined, url: string, id: number) {
    if (!view) return;
    try {
        const output = await fetchPageText(url || '', 8000);
        view.webview.postMessage({ type: 'toolWebFetchResult', id, url, output: output || '(página vacía)' });
    } catch (err: unknown) {
        view.webview.postMessage({ type: 'toolWebFetchResult', id, error: errMsg(err), url });
    }
}
