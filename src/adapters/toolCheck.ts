/**
 * Giskard Assistant VSCode Extension — Adapter: tool `check` (wave 100)
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Corre el chequeo NATIVO del proyecto (node --check, tsc, cargo check,
 * go vet, python ast…) y devuelve la salida real al modelo, que puede
 * corregir y volver a chequear. Sólo ejecuta comandos fijos detectados por
 * core/projectCheck: el modelo no puede inyectar comandos.
 */

import * as vscode from 'vscode';
import { detectCheckPlan } from '../core/projectCheck';
import { resolveExecCwd, runLocalCommand } from '../core/localExec';
import { isUriAllowed, resolveWorkspaceUri } from './toolWorkspace';

const MAX_LINES = 40;
const MAX_CHARS = 4000;

function tail(text: string): string {
    const raw = String(text || '').trim();
    if (!raw) return '';
    return raw.split('\n').slice(-MAX_LINES).join('\n').slice(-MAX_CHARS);
}

export async function handleToolCheck(
    view: vscode.WebviewView | undefined,
    targetPath: string | undefined,
    id: number
) {
    if (!view) return;
    if (!vscode.workspace.isTrusted) {
        view.webview.postMessage({
            type: 'toolCheckResult',
            id,
            targetPath: targetPath || '',
            ok: false,
            error: 'Workspace no confiable: el chequeo está deshabilitado hasta que confíes en la carpeta (Workspace Trust).'
        });
        return;
    }
    try {
        const folder = vscode.workspace.workspaceFolders?.[0];
        if (!folder) throw new Error('No hay workspace abierto para chequear.');

        let relTarget = '';
        if (targetPath && String(targetPath).trim()) {
            const uri = resolveWorkspaceUri(String(targetPath));
            if (!uri || !(await isUriAllowed(uri))) {
                throw new Error(`Ruta fuera del workspace o no permitida: ${targetPath}`);
            }
            relTarget = vscode.workspace.asRelativePath(uri, false);
        }

        const rootFiles: string[] = [];
        const entries = await vscode.workspace.fs.readDirectory(folder.uri);
        for (const [name, type] of entries.slice(0, 500)) {
            if (type === vscode.FileType.File) rootFiles.push(name);
        }

        let lintScript: string | null = null;
        if (rootFiles.includes('package.json')) {
            try {
                const raw = await vscode.workspace.fs.readFile(
                    vscode.Uri.joinPath(folder.uri, 'package.json')
                );
                const pkg = JSON.parse(Buffer.from(raw).toString('utf8'));
                if (pkg && pkg.scripts && typeof pkg.scripts.lint === 'string') lintScript = pkg.scripts.lint;
            } catch {
                /* package.json ilegible: se ignora el marcador */
            }
        }

        const plan = detectCheckPlan({ rootFiles, targetPath: relTarget, lintScript });
        if (!plan) {
            view.webview.postMessage({
                type: 'toolCheckResult',
                id,
                targetPath: relTarget,
                ok: false,
                label: 'sin chequeo detectado',
                output:
                    'No se detectó un chequeo automático para este proyecto. ' +
                    'Usá exec con el comando de lint/test del proyecto (por ejemplo npm test, pytest -q).'
            });
            return;
        }

        const cfg = vscode.workspace.getConfiguration('giskard-assistant');
        const timeoutSec = Math.max(5, Math.min(900, Number(cfg.get<number>('checkTimeoutSec', 180)) || 180));
        const cwd = resolveExecCwd(folder.uri.fsPath);
        const res = await runLocalCommand(plan.command, plan.args, {
            cwd,
            timeoutMs: timeoutSec * 1000
        });
        const raw = tail(res.output || '');
        const output = raw || (res.success ? '(sin salida — OK)' : res.error || 'falló');
        view.webview.postMessage({
            type: 'toolCheckResult',
            id,
            targetPath: relTarget,
            label: plan.label,
            ok: Boolean(res.success),
            output
        });
    } catch (err: any) {
        view.webview.postMessage({
            type: 'toolCheckResult',
            id,
            targetPath: targetPath || '',
            ok: false,
            label: 'check',
            error: err?.message || String(err)
        });
    }
}
