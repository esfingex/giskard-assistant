/**
 * Giskard Assistant VSCode Extension — Adapter: Tool Call Handlers & Workspace Resolution
 * Copyright (C) 2025-2026 Giskard Project
 */

import * as vscode from 'vscode';
import * as path from 'path';
import { getExclusionPatterns } from '../core/api';
import { isExcludedPath } from '../core/exclusions';
import { isSensitivePath } from '../core/security';
import { isBinaryPath } from '../core/fileKind';
import { appendAppLog } from '../core/appLog';
import { applyTextReplacement } from '../core/textEdits';
import { formatReadWindow, readLineWindow } from '../core/readWindow';
import { normalizeExec, resolveExecCwd, runLocalCommand } from '../core/localExec';
import { buildSandboxExec, findBwrap } from '../core/execSandbox';
import { describeDelta, diffSnapshots, snapshotTree } from '../core/workspaceSnapshot';
// Ciclo ESM seguro: function declarations hoisted, sin uso a nivel de evaluación de módulo.
import { applyCodeToDocument } from './toolApply';
import {
    canWriteWorkspacePath,
    isExcludedUri,
    isUriAllowed,
    resolveWorkspaceFile,
    resolveWorkspaceUri,
    toolExcludeGlob
} from './toolWorkspace';
import { errMsg } from '../core/errMsg';
import { policyDenied } from './toolPolicyGate';

export { isLikelyFilePath, isUriInsideWorkspace } from './toolWorkspace';
export { canWriteWorkspacePath, isUriAllowed, resolveWorkspaceFile, resolveWorkspaceUri };

export async function handleOpenFile(relativePath: string) {
    try {
        const doc = await resolveWorkspaceFile(relativePath);
        if (doc) {
            await vscode.window.showTextDocument(doc, { preview: false });
        } else {
            vscode.window.showErrorMessage(
                `Giskard: No se encontró el archivo '${relativePath}' en el workspace.`
            );
        }
    } catch (err: unknown) {
        vscode.window.showErrorMessage(`Giskard: Error al abrir '${relativePath}': ${errMsg(err)}`);
    }
}

export async function handleToolReadFile(
    view: vscode.WebviewView | undefined,
    targetPath: string,
    id: number,
    startLine?: number,
    endLine?: number,
    maxChars = 14000
) {
    if (!view) return;
    try {
        if (isSensitivePath(targetPath)) {
            throw new Error(`Archivo sensible protegido por la política de seguridad: ${targetPath}`);
        }
        if (isBinaryPath(targetPath)) {
            throw new Error(
                `Archivo binario (${targetPath}): no se lee como texto. Usá una herramienta externa (pdfplumber/OCR) o pedí el script para procesarlo.`
            );
        }
        const targetUri = resolveWorkspaceUri(targetPath);
        if (
            targetUri &&
            isExcludedPath(vscode.workspace.asRelativePath(targetUri, false), getExclusionPatterns())
        ) {
            throw new Error(`Archivo excluido por File Exclusions: ${targetPath}`);
        }
        const doc = await resolveWorkspaceFile(targetPath);
        if (!doc) throw new Error(`Archivo no encontrado en el workspace: ${targetPath}`);
        if (isExcludedUri(doc.uri)) {
            throw new Error(`Archivo excluido por File Exclusions: ${targetPath}`);
        }
        const window = readLineWindow(doc.getText(), startLine, endLine, maxChars);
        if (window.endLine < window.startLine) {
            throw new Error(`Rango fuera del archivo '${targetPath}' (total_lines=${window.totalLines}).`);
        }
        view.webview.postMessage({
            type: 'toolReadFileResult',
            id,
            content: formatReadWindow(targetPath, window),
            path: targetPath,
            startLine: window.startLine,
            endLine: window.endLine,
            totalLines: window.totalLines,
            truncated: window.truncated,
            nextStart: window.nextStart
        });
    } catch (err: unknown) {
        view.webview.postMessage({ type: 'toolReadFileResult', id, error: errMsg(err), path: targetPath });
    }
}

export async function handleToolWriteFile(
    view: vscode.WebviewView | undefined,
    targetPath: string,
    content: string,
    id: number
) {
    if (!view) return;
    if (policyDenied(view, 'write_file', 'toolWriteFileResult', id, { path: targetPath })) return;
    if (!vscode.workspace.isTrusted) {
        // Wave 078: antes salía sin dejar rastro — el operador veía "APROBADA"
        // y ningún archivo, sin pista de que era Workspace Trust.
        appendAppLog(`write_file BLOQUEADO: workspace no confiable (${targetPath})`);
        view.webview.postMessage({
            type: 'toolWriteFileResult',
            id,
            error:
                'Workspace no confiable (Restricted Mode): las escrituras están deshabilitadas. ' +
                'Habilitalo con el botón de la tuerca ⚙️ o con "Workspaces: Manage Workspace Trust" y volvé a intentar.',
            path: targetPath
        });
        return;
    }
    try {
        if (isSensitivePath(targetPath)) {
            throw new Error(`Archivo sensible protegido por la política de seguridad: ${targetPath}`);
        }
        const doc = await resolveWorkspaceFile(targetPath, { exact: true });
        if (doc) {
            // Wave 090: el doc puede venir de un buffer en memoria de un archivo
            // que ya no existe en disco (se borró desde la terminal o el árbol).
            // applyCodeToDocument comparaba igual → "noop" y el archivo nunca
            // volvía a crearse.
            const onDisk = await Promise.resolve(vscode.workspace.fs.stat(doc.uri)).then(
                () => true,
                () => false
            );
            if (!onDisk) {
                await vscode.workspace.fs.writeFile(doc.uri, new TextEncoder().encode(content));
                await vscode.window.showTextDocument(doc, { preview: false });
                appendAppLog(`write_file RESTAURADO: ${targetPath} (no estaba en disco)`);
                view.webview.postMessage({
                    type: 'toolWriteFileResult',
                    id,
                    success: true,
                    path: targetPath,
                    mode: 'new'
                });
                return;
            }
            // Smart-apply: partial edits with anchors; never silently destroy the file
            const result = await applyCodeToDocument(doc, content);
            await doc.save();
            await vscode.window.showTextDocument(doc, { preview: false });
            if (result.applied) {
                appendAppLog(`write_file OK: ${targetPath} (${result.mode})`);
                view.webview.postMessage({
                    type: 'toolWriteFileResult',
                    id,
                    success: true,
                    path: targetPath,
                    mode: result.mode
                });
            } else if (result.mode === 'noop') {
                appendAppLog(`write_file NOOP: ${targetPath}`);
                view.webview.postMessage({
                    type: 'toolWriteFileResult',
                    id,
                    success: true,
                    path: targetPath,
                    mode: 'noop'
                });
            } else {
                appendAppLog(`write_file FALLÓ: ${targetPath}: ${result.message || 'no aplicable'}`);
                view.webview.postMessage({
                    type: 'toolWriteFileResult',
                    id,
                    error: result.message || 'No se pudieron aplicar los cambios',
                    path: targetPath
                });
            }
        } else {
            const newUri = await canWriteWorkspacePath(targetPath);
            if (!newUri) {
                throw new Error(`Ruta fuera del workspace, excluida o no permitida: ${targetPath}`);
            }
            const enc = new TextEncoder();
            // Wave 062: writeFile no crea directorios padre; una ruta nueva
            // tipo src/nueva-carpeta/archivo.ts fallaba en silencio.
            await vscode.workspace.fs.createDirectory(vscode.Uri.file(path.dirname(newUri.fsPath)));
            await vscode.workspace.fs.writeFile(newUri, enc.encode(content));
            const newDoc = await vscode.workspace.openTextDocument(newUri);
            if (
                vscode.workspace.getConfiguration('giskard-assistant').get<boolean>('openFileOnWrite', true)
            ) {
                await vscode.window.showTextDocument(newDoc, { preview: false });
            }
            appendAppLog(`write_file NUEVO: ${targetPath}`);
            view.webview.postMessage({
                type: 'toolWriteFileResult',
                id,
                success: true,
                path: targetPath,
                mode: 'new'
            });
        }
    } catch (err: unknown) {
        appendAppLog(`write_file ERROR: ${targetPath}: ${errMsg(err)}`);
        view.webview.postMessage({ type: 'toolWriteFileResult', id, error: errMsg(err), path: targetPath });
    }
}

/**
 * Wave 033 — edit_file: reemplazo quirúrgico por old_text exacto (la tool
 * que los agentes esperan: coincidencia byte a byte, 0/N ocurrencias son
 * error honesto con recuento; replaceAll=true opta por el múltiple).
 * Rutas relativas al workspace, con el mismo sandbox/exclusiones que el
 * resto de las tools de efecto. El cambio entra por WorkspaceEdit (undo
 * disponible en el editor), no por reescritura ciega del archivo.
 */
export async function handleToolEditFile(
    view: vscode.WebviewView | undefined,
    targetPath: string,
    oldText: string,
    newText: string,
    replaceAll: boolean,
    id: number
) {
    if (!view) return;
    if (policyDenied(view, 'edit_file', 'toolEditFileResult', id, { path: targetPath })) return;
    if (!vscode.workspace.isTrusted) {
        view.webview.postMessage({
            type: 'toolEditFileResult',
            id,
            path: targetPath,
            error: 'Workspace no confiable: las ediciones están deshabilitadas hasta que confíes en la carpeta (Workspace Trust).'
        });
        return;
    }
    try {
        if (isSensitivePath(targetPath)) {
            throw new Error(`Archivo sensible protegido por la política de seguridad: ${targetPath}`);
        }
        const targetUri = resolveWorkspaceUri(targetPath);
        if (
            targetUri &&
            isExcludedPath(vscode.workspace.asRelativePath(targetUri, false), getExclusionPatterns())
        ) {
            throw new Error(`Archivo excluido por File Exclusions: ${targetPath}`);
        }
        const doc = await resolveWorkspaceFile(targetPath, { exact: true });
        if (!doc) throw new Error(`Archivo no encontrado en el workspace: ${targetPath}`);

        const result = applyTextReplacement(doc.getText(), oldText, newText, replaceAll);
        if (!result.ok) throw new Error(result.error);

        // WorkspaceEdit: replace por RANGO exacto (no reescribe el archivo
        // entero) y el usuario tiene undo nativo.
        const edit = new vscode.WorkspaceEdit();
        const rel = doc.getText();
        let searchFrom = 0;
        let ranges = 0;
        for (;;) {
            const at = rel.indexOf(oldText, searchFrom);
            if (at === -1) break;
            edit.replace(
                doc.uri,
                new vscode.Range(doc.positionAt(at), doc.positionAt(at + oldText.length)),
                newText
            );
            ranges++;
            searchFrom = at + oldText.length;
            if (!replaceAll) break;
        }
        const applied = await vscode.workspace.applyEdit(edit);
        if (!applied) throw new Error('VS Code rechazó el WorkspaceEdit (archivo ro/read-only?)');
        if (doc.isDirty) await doc.save();

        view.webview.postMessage({
            type: 'toolEditFileResult',
            id,
            path: targetPath,
            success: true,
            mode: 'replace',
            count: ranges || result.occurrences
        });
    } catch (err: unknown) {
        view.webview.postMessage({
            type: 'toolEditFileResult',
            id,
            path: targetPath,
            error: errMsg(err) || String(err)
        });
    }
}

export async function handleToolExec(
    view: vscode.WebviewView | undefined,
    command: string,
    args: string[],
    id: number
) {
    if (!view) return;
    if (policyDenied(view, 'exec', 'toolExecResult', id, { command })) return;
    if (!vscode.workspace.isTrusted) {
        view.webview.postMessage({
            type: 'toolExecResult',
            id,
            command,
            error: 'Workspace no confiable: la ejecución de comandos está deshabilitada hasta que confíes en la carpeta (Workspace Trust).'
        });
        return;
    }
    // Wave 108: para traducir errores de la jaula en el catch.
    let execBin = command;
    let sandboxUsed = false;
    try {
        // Wave 079: el comando corre LOCAL, en el cwd del workspace. El
        // connector queda sólo como proveedor de modelos: su allowlist es para
        // sus propios agentes, no para el chat.
        const folder = vscode.workspace.workspaceFolders?.[0];
        const normalized = normalizeExec(command, args);
        if (normalized.error) throw new Error(normalized.error);
        const bin = normalized.command;
        const argv = normalized.args;
        execBin = bin;
        const cfg = vscode.workspace.getConfiguration('giskard-assistant');
        const timeoutSec = Math.max(1, Math.min(3600, Number(cfg.get<number>('execTimeoutSec', 120)) || 120));
        const cwd = resolveExecCwd(folder?.uri.fsPath);
        // Wave 108: jaula. Con workspaceSandbox activo (default), el comando
        // corre dentro de bubblewrap: sólo el workspace + dirs de sistema (ro).
        // El modelo ya no puede leer `../otro-proyecto` ni el HOME real.
        const sandboxOn = cfg.get<boolean>('workspaceSandbox', true);
        let runBin = bin;
        let runArgv = argv;
        if (sandboxOn) {
            const sandbox = buildSandboxExec({
                bin,
                args: argv,
                workspace: cwd,
                bwrapPath: findBwrap()
            });
            if ('error' in sandbox) throw new Error(sandbox.error);
            runBin = sandbox.command;
            runArgv = sandbox.args;
            sandboxUsed = true;
        }
        // Wave 084: snapshot antes/después. El modelo ve el efecto real en disco
        // (creados/modificados/borrados) en vez de suponerlo.
        const before = await snapshotTree(cwd).catch(() => null);
        const res = await runLocalCommand(runBin, runArgv, { cwd, timeoutMs: timeoutSec * 1000 });
        const after = await snapshotTree(cwd).catch(() => null);
        const deltaText = before && after ? describeDelta(diffSnapshots(before, after)) : '';
        const line = `${bin} ${argv.join(' ')}`.trim();
        if (!res.success) {
            appendAppLog(`exec ERROR: ${line}: ${res.error || 'falló'}`);
            // Wave 081: sin la salida el modelo no puede corregir (sólo veía
            // "Salió con código 1"). Se manda el tail del stdout/stderr.
            const raw = String(res.output || '').trim();
            const tail = raw.split('\n').slice(-15).join('\n').slice(-1500);
            // Wave 083: PEP 668 ("externally managed") mandaba al modelo a
            // probar --break-system-packages y a inventar requirements.txt.
            // La salida correcta es un venv del workspace, y se lo decimos.
            const managed =
                /externally[- ]managed|externally managed environment|pacman -S|break-system-packages/i.test(
                    raw
                );
            const venvHint = managed
                ? '\n\nSugerencia: no instales en el entorno global. Creá el entorno local del ' +
                  'proyecto y usá sus binarios (ej.: "python3 -m venv .venv" y ".venv/bin/pip install ' +
                  '<paquete>"; en Node, dependencias locales + npx). Sin sudo, sin ' +
                  '--break-system-packages y sin bash -c.'
                : '';
            throw new Error(
                (res.error || 'Error ejecutando comando') + (tail ? `\n${tail}` : '') + deltaText + venvHint
            );
        }
        appendAppLog(`exec OK${sandboxOn ? ' (sandbox)' : ''}: ${line}`);
        view.webview.postMessage({
            type: 'toolExecResult',
            id,
            command: bin,
            output: (res.output || '') + deltaText
        });
    } catch (err: unknown) {
        let message = String(errMsg(err));
        // Wave 108: dentro de la jaula, un binario inexistente lo reporta
        // bwrap ("execvp X: No such file or directory"). Devolvemos el mismo
        // error accionable de siempre en vez de un mensaje de bubblewrap.
        if (sandboxUsed && /execvp\s+.*No such file or directory/i.test(message)) {
            message =
                `No se encontró '${execBin}' en PATH. Instalalo o usá la ruta completa. ` +
                `(Se ejecuta en jaula bubblewrap; el binario no existe dentro del sandbox.)`;
        }
        appendAppLog(`exec ERROR: ${command} ${args.join(' ')}: ${message}`.trim());
        view.webview.postMessage({ type: 'toolExecResult', id, command, error: message });
    }
}

/** List directory entries (names only, bounded) so the model can explore the project structure */
export async function handleToolListDir(
    view: vscode.WebviewView | undefined,
    targetPath: string,
    id: number
) {
    if (!view) return;
    try {
        if (isSensitivePath(targetPath)) {
            throw new Error(`Directorio sensible protegido por la política de seguridad: ${targetPath}`);
        }
        const dirUri = resolveWorkspaceUri(targetPath);
        if (!dirUri || !(await isUriAllowed(dirUri))) {
            throw new Error(`Ruta fuera del workspace o no válida: ${targetPath || '.'}`);
        }
        const relDir = vscode.workspace.asRelativePath(dirUri, false);
        const patterns = getExclusionPatterns();
        if (relDir && isExcludedPath(relDir, patterns)) {
            throw new Error(`Directorio excluido por File Exclusions: ${targetPath || relDir}`);
        }
        const entries = await vscode.workspace.fs.readDirectory(dirUri);
        const sorted = entries
            .filter(
                ([name]) =>
                    !isExcludedPath(relDir ? `${relDir}/${name}` : name, patterns) &&
                    !isSensitivePath(relDir ? `${relDir}/${name}` : name)
            )
            .map(([name, type]) => (type === vscode.FileType.Directory ? '📁 ' : '📄 ') + name)
            .sort();
        const listing = sorted.slice(0, 200).join('\n');
        view.webview.postMessage({ type: 'toolListDirResult', id, path: targetPath || '.', listing });
    } catch (err: unknown) {
        view.webview.postMessage({ type: 'toolListDirResult', id, error: errMsg(err), path: targetPath });
    }
}

/** Content grep across the workspace (bounded). Manual scan because @types/vscode lacks findTextInFiles */
export async function handleToolSearch(view: vscode.WebviewView | undefined, query: string, id: number) {
    if (!view) return;
    try {
        if (!query || !query.trim()) throw new Error('Query de búsqueda vacía');
        const q = query.trim().toLowerCase();
        const candidates = (await vscode.workspace.findFiles('**/*', toolExcludeGlob(), 400)).filter(
            (uri) => !isExcludedUri(uri) && !isSensitivePath(vscode.workspace.asRelativePath(uri, false))
        );
        const results: string[] = [];
        for (const uri of candidates.slice(0, 200)) {
            if (!(await isUriAllowed(uri))) continue;
            try {
                const doc = await vscode.workspace.openTextDocument(uri);
                const text = doc.getText();
                if (text.length > 200000) continue; // skip huge/binary files
                const lines = text.split('\n');
                for (let i = 0; i < lines.length && results.length < 50; i++) {
                    if (lines[i].toLowerCase().includes(q)) {
                        results.push(`${vscode.workspace.asRelativePath(uri)}:${i + 1}`);
                    }
                }
            } catch {
                /* skip unreadable/binary */
            }
            if (results.length >= 50) break;
        }
        view.webview.postMessage({ type: 'toolSearchResult', id, query: q, files: results });
    } catch (err: unknown) {
        view.webview.postMessage({ type: 'toolSearchResult', id, error: errMsg(err), query });
    }
}

/** Glob files by pattern (bounded) */
export async function handleToolGlob(view: vscode.WebviewView | undefined, pattern: string, id: number) {
    if (!view) return;
    try {
        const matches = (await vscode.workspace.findFiles(pattern || '**/*', toolExcludeGlob(), 100)).filter(
            (uri) => !isExcludedUri(uri) && !isSensitivePath(vscode.workspace.asRelativePath(uri, false))
        );
        const files: string[] = [];
        for (const uri of matches) {
            if (!(await isUriAllowed(uri))) continue;
            files.push(vscode.workspace.asRelativePath(uri));
            if (files.length >= 100) break;
        }
        view.webview.postMessage({ type: 'toolGlobResult', id, pattern: pattern || '**/*', files });
    } catch (err: unknown) {
        view.webview.postMessage({ type: 'toolGlobResult', id, error: errMsg(err), pattern });
    }
}

// Wave 025: el parser puro vive en core/toolCalls.ts; el adapter re-exporta
// para mantener los call-sites y el drift guard sin cambios.
export { extractToolCalls, READ_ONLY_ACTIONS, isReadOnlyAction } from '../core/toolCalls';
export type { HostToolCall } from '../core/toolCalls';

/** Fase 2: execute a READ-ONLY tool and return its text result (host-side agent loop) */
export { executeReadOnlyTool } from './toolReadOnly';
