/**
 * Giskard Assistant VSCode Extension — Adapter: vista efectiva del chat
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 071: todo el código del chat (prompts, streams, tools, MCP, permisos)
 * está escrito contra `WebviewView`, pero un `WebviewPanel` no tiene `view`
 * — sólo `webview`. El chat abierto como pestaña de editor quedaba mudo:
 * `handlePrompt` hacía `host.getView()` y retornaba sin request ni error.
 *
 * Ningún adapter usa otra cosa que `view.webview`, así que basta con envolver
 * el panel en una vista mínima.
 */

import * as vscode from 'vscode';

/** Devuelve la vista del sidebar si existe; si no, una vista que envuelve el panel. */
export function effectiveWebviewView(
    view: vscode.WebviewView | undefined,
    panel: vscode.WebviewPanel | undefined
): vscode.WebviewView | undefined {
    if (view) return view;
    if (!panel) return undefined;
    return { webview: panel.webview } as unknown as vscode.WebviewView;
}
