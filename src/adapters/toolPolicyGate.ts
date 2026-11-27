/**
 * Giskard Assistant VSCode Extension — Adapter: gate de política de permisos
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 118: enforcement host-side de .giskard/permissions.json — deny corta
 * la ejecución de la tool con feedback accionable al modelo (que no debe
 * reintentar). Célula propia para mantener toolHandlers.ts bajo 500 líneas.
 */

import * as vscode from 'vscode';
import { denialMessage, loadPolicy, policyDecision } from '../core/permissionPolicy';

export function policyDenied(
    view: vscode.WebviewView | undefined,
    action: string,
    resultType: string,
    id: number,
    extra: Record<string, unknown> = {}
): boolean {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const decision = policyDecision(loadPolicy(root), action);
    if (decision !== 'deny') return false;
    view?.webview.postMessage({ type: resultType, id, error: denialMessage(action), ...extra });
    return true;
}
