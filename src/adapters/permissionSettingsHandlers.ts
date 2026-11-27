/**
 * Giskard Assistant VSCode Extension — Adapter: Permisos del agente (tuerca)
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 065: la tuerca del chat lee/escribe las settings de permisos sin que
 * el operador tenga que abrir Settings. Todo se guarda en User (machine).
 */

import * as vscode from 'vscode';
import * as path from 'path';
import { isSensitivePath } from '../core/security';
import { appendAppLog } from '../core/appLog';
import { errMsg } from '../core/errMsg';

const SECTION = 'giskard-assistant';

export interface PermissionSettings {
    /** Wave 078: sin Workspace Trust las escrituras están bloqueadas. */
    trusted?: boolean;
    toolPermissions: 'ask' | 'auto';
    workspaceSandbox: boolean;
    toolApprovalTimeout: number;
    allowedWriteRoots: string[];
}

function config(): vscode.WorkspaceConfiguration {
    return vscode.workspace.getConfiguration(SECTION);
}

export function readPermissionSettings(): PermissionSettings {
    const cfg = config();
    return {
        trusted: vscode.workspace.isTrusted,
        toolPermissions: cfg.get<'ask' | 'auto'>('toolPermissions', 'ask') === 'auto' ? 'auto' : 'ask',
        workspaceSandbox: cfg.get<boolean>('workspaceSandbox', true),
        toolApprovalTimeout: Math.max(
            0,
            Math.min(3600, Number(cfg.get<number>('toolApprovalTimeout', 0)) || 0)
        ),
        allowedWriteRoots: sanitizeAllowedRoots(cfg.get<unknown>('allowedWriteRoots', []))
    };
}

/** Solo paths absolutos, existentes no requeridos, no sensibles y únicos. */
export function sanitizeAllowedRoots(values: unknown): string[] {
    const list = Array.isArray(values) ? values : [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of list) {
        const value = String(raw || '').trim();
        if (!value || !path.isAbsolute(value)) continue;
        const resolved = path.resolve(value);
        if (resolved === path.parse(resolved).root) continue; // nunca "/"
        if (isSensitivePath(resolved)) continue;
        if (seen.has(resolved)) continue;
        seen.add(resolved);
        out.push(resolved);
    }
    return out;
}

export function sendPermissionSettings(view: vscode.WebviewView | undefined, saved = false): void {
    if (!view) return;
    view.webview.postMessage({ type: 'permissionSettings', ...readPermissionSettings(), saved });
}

/**
 * Guarda la configuración. En workspace no confiable se fuerzan los valores
 * seguros (ask + sandbox + sin raíces extra) aunque el webview pida otra cosa.
 */
export async function handleSavePermissionSettings(
    view: vscode.WebviewView | undefined,
    data: Partial<PermissionSettings>
): Promise<void> {
    const trusted = vscode.workspace.isTrusted;
    const next: PermissionSettings = {
        toolPermissions: trusted && data.toolPermissions === 'auto' ? 'auto' : 'ask',
        workspaceSandbox: trusted ? Boolean(data.workspaceSandbox) : true,
        toolApprovalTimeout: Math.max(0, Math.min(3600, Number(data.toolApprovalTimeout) || 0)),
        allowedWriteRoots: trusted ? sanitizeAllowedRoots(data.allowedWriteRoots) : []
    };

    try {
        const cfg = config();
        await cfg.update('toolPermissions', next.toolPermissions, vscode.ConfigurationTarget.Global);
        await cfg.update('workspaceSandbox', next.workspaceSandbox, vscode.ConfigurationTarget.Global);
        await cfg.update('toolApprovalTimeout', next.toolApprovalTimeout, vscode.ConfigurationTarget.Global);
        await cfg.update('allowedWriteRoots', next.allowedWriteRoots, vscode.ConfigurationTarget.Global);
        appendAppLog(
            `permisos actualizados: tools=${next.toolPermissions} sandbox=${next.workspaceSandbox} ` +
                `timeout=${next.toolApprovalTimeout}s roots=${next.allowedWriteRoots.length}`
        );
        sendPermissionSettings(view, true);
    } catch (err: unknown) {
        view?.webview.postMessage({
            type: 'permissionSettingsError',
            error: `No se pudieron guardar los permisos: ${errMsg(err)}`
        });
    }
}
