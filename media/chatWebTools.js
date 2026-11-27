/**
 * Giskard Assistant VSCode Extension — Célula webview: tools web nativas
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 112/113: routing de web_search/web_fetch. Célula aparte para que
 * chatTools.js quede bajo 500 líneas. Scope global compartido (wave 7b).
 */
function routeWebToolCall(action, call) {
    if (action === 'web_search') {
        appendActivityPill(
            '🌐 Buscando en la web <code>' + escapeHtml(call.query || '') + '</code>...',
            '🌐'
        );
        vscode.postMessage({ type: 'toolWebSearch', query: call.query || '', id: Date.now() });
        return true;
    }
    if (action === 'web_fetch') {
        appendActivityPill(
            '🌐 Leyendo <code>' + escapeHtml(call.url || call.query || '') + '</code>...',
            '🌐'
        );
        vscode.postMessage({ type: 'toolWebFetch', url: call.url || call.query || '', id: Date.now() });
        return true;
    }
    return false;
}
