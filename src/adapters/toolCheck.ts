/**
 * Giskard Assistant VSCode Extension — Adapter: tool `check` (waves 100/104)
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 104: el chequeo deja de duplicar linters. Orden:
 *   1. diagnósticos que publican las extensiones del editor (ESLint, Pylance,
 *      rust-analyzer, gopls...) vía `vscode.languages.getDiagnostics`;
 *   2. si no hay language server, el chequeo fijo del proyecto
 *      (core/projectCheck: node --check, tsc, cargo check, go vet, python ast).
 * El comando es el fallback de CI/headless, no la fuente primaria.
 *
 * Sólo se ejecutan comandos fijos detectados: el modelo no inyecta comandos.
 */

import * as vscode from 'vscode';
import { detectCheckPlan } from '../core/projectCheck';
import { formatDiagnostics, onlyErrors, summarize, type DiagnosticItem } from '../core/diagnostics';
import { resolveExecCwd, runLocalCommand } from '../core/localExec';
import { buildSandboxExec, findBwrap } from '../core/execSandbox';
import { isUriAllowed, resolveWorkspaceUri } from './toolWorkspace';
import { errMsg } from '../core/errMsg';

const MAX_LINES = 40;
const MAX_CHARS = 4000;

function tail(text: string): string {
    const raw = String(text || '').trim();
    if (!raw) return '';
    return raw.split('\n').slice(-MAX_LINES).join('\n').slice(-MAX_CHARS);
}

function severityName(sev: vscode.DiagnosticSeverity): DiagnosticItem['severity'] {
    if (sev === vscode.DiagnosticSeverity.Error) return 'error';
    if (sev === vscode.DiagnosticSeverity.Warning) return 'warning';
    if (sev === vscode.DiagnosticSeverity.Information) return 'info';
    return 'hint';
}

/** Diagnósticos vivos del editor para una URI (los publica cualquier extensión). */
function collectDiagnostics(uri: vscode.Uri): DiagnosticItem[] {
    const rel = vscode.workspace.asRelativePath(uri, false);
    return vscode.languages.getDiagnostics(uri).map((d) => ({
        file: rel,
        line: d.range.start.line + 1,
        column: d.range.start.character + 1,
        severity: severityName(d.severity),
        message: String(d.message || ''),
        source: d.source
    }));
}

/** Abre el archivo en la línea del diagnóstico (tarjeta clickeable). */
export async function handleOpenDiagnostic(
    targetPath: string | undefined,
    line: number | undefined,
    column: number | undefined
) {
    const uri = resolveWorkspaceUri(String(targetPath || ''));
    if (!uri || !(await isUriAllowed(uri))) return;
    const doc = await vscode.workspace.openTextDocument(uri).then(
        (d) => d,
        () => null
    );
    if (!doc) return;
    const lineIdx = Math.max(0, Math.floor(Number(line) || 1) - 1);
    const colIdx = Math.max(0, Math.floor(Number(column) || 1) - 1);
    const position = new vscode.Position(Math.min(lineIdx, Math.max(0, doc.lineCount - 1)), colIdx);
    await vscode.window.showTextDocument(doc, {
        preview: false,
        selection: new vscode.Range(position, position)
    });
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
        let targetUri: vscode.Uri | null = null;
        if (targetPath && String(targetPath).trim()) {
            targetUri = resolveWorkspaceUri(String(targetPath));
            if (!targetUri || !(await isUriAllowed(targetUri))) {
                throw new Error(`Ruta fuera del workspace o no permitida: ${targetPath}`);
            }
            relTarget = vscode.workspace.asRelativePath(targetUri, false);
        }

        // 1) Diagnósticos del editor (ESLint/Pylance/rust-analyzer/gopls…).
        //    Si hay errores, son la fuente autoritativa: no hace falta correr
        //    el comando (el language server ya vio el problema).
        const before = targetUri ? collectDiagnostics(targetUri) : [];
        const errorsBefore = onlyErrors(before);
        if (errorsBefore.length > 0) {
            view.webview.postMessage({
                type: 'toolCheckResult',
                id,
                targetPath: relTarget,
                label: `diagnósticos ${relTarget}`,
                source: 'diagnostics',
                ok: false,
                diagnostics: before,
                output:
                    `${summarize(before)} del editor\n` +
                    formatDiagnostics(errorsBefore) +
                    '\n\nCorregí estos errores y volvé a llamar a check.'
            });
            return;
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

        // 2) Fallback: chequeo fijo del proyecto (headless o sin language server).
        const plan = detectCheckPlan({ rootFiles, targetPath: relTarget, lintScript });
        if (!plan) {
            const warnings = before.filter((d) => d.severity !== 'error');
            view.webview.postMessage({
                type: 'toolCheckResult',
                id,
                targetPath: relTarget,
                source: 'diagnostics',
                label: 'diagnósticos del editor',
                ok: true,
                diagnostics: before,
                output:
                    (warnings.length ? formatDiagnostics(warnings) + '\n\n' : '') +
                    'Sin errores de diagnóstico y sin chequeo automático para este proyecto. ' +
                    'Para tests usá exec (pytest -q, node --test…).'
            });
            return;
        }

        const cfg = vscode.workspace.getConfiguration('giskard-assistant');
        const timeoutSec = Math.max(5, Math.min(900, Number(cfg.get<number>('checkTimeoutSec', 180)) || 180));
        const cwd = resolveExecCwd(folder.uri.fsPath);
        // Wave 108: el chequeo del proyecto también corre jaulado (los scripts
        // de package.json pueden hacer cualquier cosa).
        const sandboxOn = cfg.get<boolean>('workspaceSandbox', true);
        let runCmd = plan.command;
        let runArgs = plan.args;
        if (sandboxOn) {
            const sandbox = buildSandboxExec({
                bin: plan.command,
                args: plan.args,
                workspace: cwd,
                bwrapPath: findBwrap()
            });
            if ('error' in sandbox) throw new Error(sandbox.error);
            runCmd = sandbox.command;
            runArgs = sandbox.args;
        }
        const res = await runLocalCommand(runCmd, runArgs, {
            cwd,
            timeoutMs: timeoutSec * 1000
        });

        // 3) Releer diagnósticos: el language server pudo publicar errores
        //    nuevos mientras corría el comando (tipos, imports, etc.).
        const after = targetUri ? collectDiagnostics(targetUri) : [];
        const errorsAfter = onlyErrors(after);
        const warningsAfter = after.filter((d) => d.severity !== 'error');

        const raw = tail(res.output || '');
        const cmdText = raw || (res.success ? '(sin salida — OK)' : res.error || 'falló');
        const diagText = errorsAfter.length
            ? `\n\nErrores del editor:\n${formatDiagnostics(errorsAfter)}`
            : warningsAfter.length
              ? `\n\nDiagnósticos del editor (no bloquean):\n${formatDiagnostics(warningsAfter, 5)}`
              : '';

        view.webview.postMessage({
            type: 'toolCheckResult',
            id,
            targetPath: relTarget,
            label: plan.label,
            source: errorsAfter.length ? 'diagnostics' : 'command',
            ok: Boolean(res.success) && errorsAfter.length === 0,
            diagnostics: after,
            output: cmdText + diagText
        });
    } catch (err: unknown) {
        view.webview.postMessage({
            type: 'toolCheckResult',
            id,
            targetPath: targetPath || '',
            ok: false,
            label: 'check',
            error: errMsg(err) || String(err)
        });
    }
}
