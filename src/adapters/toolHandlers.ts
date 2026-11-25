/**
 * Giskard Assistant VSCode Extension — Adapter: Tool Call Handlers & Workspace Resolution
 * Copyright (C) 2025-2026 Giskard Project
 */

import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { getConnectorUrl, getClientId, fetchWithTimeout, getExclusionPatterns } from '../core/api';
import { buildExcludeGlob, isExcludedPath } from '../core/exclusions';
import { isBlockedWorkspacePath, isPathInside, isSensitivePath } from '../core/security';
import { readGiskardEnvelope } from '../core/httpJson';
import { applyTextReplacement } from '../core/textEdits';
import { delegateToOpenCode } from '../core/opencodeDelegation';
import { formatReadWindow, readLineWindow } from '../core/readWindow';
import { DEFAULT_EXCLUDE_DIRS } from '../core/constants';
// Ciclo ESM seguro: function declarations hoisted, sin uso a nivel de evaluación de módulo.
import { applyCodeToDocument } from './toolApply';

/** Glob de exclusión dinámico: defaults + directorios simples configurados por el usuario. */
function toolExcludeGlob(): string {
    return buildExcludeGlob(getExclusionPatterns(), DEFAULT_EXCLUDE_DIRS);
}

/** ¿La URI cae en una exclusión activa? Se evalúa contra la ruta relativa al workspace. */
function isExcludedUri(uri: vscode.Uri): boolean {
    return isExcludedPath(vscode.workspace.asRelativePath(uri, false), getExclusionPatterns());
}

/** Sandbox activo (default ON). Es la única fuente para las tools del agente. */
function workspaceSandboxEnabled(): boolean {
    return vscode.workspace.getConfiguration('giskard-assistant').get<boolean>('workspaceSandbox', true);
}

/** realpath tolerante: para archivos nuevos resuelve el directorio padre. */
async function realPathForCandidate(candidate: string): Promise<string> {
    try {
        return await fs.promises.realpath(candidate);
    } catch {
        const parent = await fs.promises
            .realpath(path.dirname(candidate))
            .catch(() => path.resolve(path.dirname(candidate)));
        return path.join(parent, path.basename(candidate));
    }
}

/**
 * ¿La URI real (siguiendo symlinks) sigue dentro del workspace? El chequeo
 * léxico anterior (`startsWith(root + '/')`) dejaba escaparse un symlink.
 */
export async function isUriInsideWorkspace(uri: vscode.Uri): Promise<boolean> {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) return false;
    const root = await fs.promises.realpath(folders[0].uri.fsPath).catch(() => folders[0].uri.fsPath);
    const candidate = await realPathForCandidate(uri.fsPath);
    return isPathInside(root, candidate);
}

/** ¿La URI puede leerse/escribirse según el sandbox del workspace? */
export async function isUriAllowed(uri: vscode.Uri): Promise<boolean> {
    if (await isSensitiveUri(uri)) return false;
    if (!workspaceSandboxEnabled()) return true;
    return await isUriInsideWorkspace(uri);
}

/** Un path sensible (por ruta relativa, nombre real o destino de symlink) no se expone. */
async function isSensitiveUri(uri: vscode.Uri): Promise<boolean> {
    return (
        isSensitivePath(vscode.workspace.asRelativePath(uri, false)) ||
        isSensitivePath(uri.fsPath) ||
        isSensitivePath(await realPathForCandidate(uri.fsPath))
    );
}

/**
 * Resuelve una ruta de ESCRITURA aplicando todas las políticas: sensible,
 * exclusiones (incluidos defaults), sandbox y realpath. Devuelve null si no
 * se puede tocar; el caller decide cómo reportarlo.
 */
export async function canWriteWorkspacePath(targetPath: string): Promise<vscode.Uri | null> {
    if (isSensitivePath(targetPath)) return null;
    const uri = resolveWorkspaceUri(targetPath);
    if (!uri || (await isSensitiveUri(uri))) return null;
    const rel = vscode.workspace.asRelativePath(uri, false);
    if (isExcludedPath(rel, [...getExclusionPatterns(), ...DEFAULT_EXCLUDE_DIRS])) return null;
    if (!(await isUriAllowed(uri))) return null;
    return uri;
}

/** Real source/editor file extensions — used to avoid treating version strings or package names as file paths */
const SOURCE_FILE_EXT_RE =
    /\.(?:ts|tsx|js|jsx|json|py|rs|md|mdx|html|css|scss|sass|less|c|cpp|cc|h|hpp|go|yaml|yml|toml|sh|bash|zsh|fish|sql|vue|svelte|astro|java|kt|kts|rb|php|env|ini|cfg|conf|xml|svg|txt|lock|gradle|properties|nix|tf|proto|mjs|cjs|mts|cts)$/i;

/** Heuristic: is this string a plausible relative/absolute file path (and not a version or package name)? */
export function isLikelyFilePath(candidate: string): boolean {
    if (!candidate || candidate.length < 4 || candidate.includes(' ')) return false;
    if (/^v?\d+(\.\d+)+$/.test(candidate)) return false; // v1.0.0 / 1.2.3
    return SOURCE_FILE_EXT_RE.test(candidate);
}

export async function resolveWorkspaceFile(targetPath: string): Promise<vscode.TextDocument | null> {
    if (!targetPath || !targetPath.trim()) return null;
    let cleanPath = targetPath.trim();

    // Sandbox del workspace (default ON): las tools del agente solo tocan
    // archivos dentro del directorio del workspace — ni rutas absolutas
    // externas, traversal con '../' ni symlinks que apunten afuera. Se
    // desactiva con la setting giskard-assistant.workspaceSandbox = false.
    const sandbox = workspaceSandboxEnabled();

    // Un secreto no se lee ni se resuelve, aunque exista dentro del workspace.
    if (isSensitivePath(cleanPath)) return null;

    // Ignore requests to read build output / node_modules / git directories.
    // Comparación por segmento: el match por substring bloqueaba también
    // `src/layout/` y `src/about/` (ambos contienen "out/").
    if (isBlockedWorkspacePath(cleanPath)) return null;

    if (sandbox && cleanPath.split(/[\\/]/).includes('..')) {
        return null; // traversal fuera del workspace bloqueado
    }

    const openAllowed = async (uri: vscode.Uri): Promise<vscode.TextDocument | null> => {
        if ((await isSensitiveUri(uri)) || isExcludedUri(uri)) return null;
        if (sandbox && !(await isUriInsideWorkspace(uri))) return null;
        try {
            return await vscode.workspace.openTextDocument(uri);
        } catch {
            return null;
        }
    };

    // 1. Absolute path check
    if (path.isAbsolute(cleanPath)) {
        const opened = await openAllowed(vscode.Uri.file(cleanPath));
        if (opened) return opened;
    }

    cleanPath = cleanPath.replace(/^\.\//, '').replace(/^\//, '');

    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) return null;

    // 2. Direct joinPath relative to workspace root
    const direct = await openAllowed(vscode.Uri.joinPath(folders[0].uri, cleanPath));
    if (direct) return direct;

    // 3. Fallback search via findFiles excluding build/dependency dirs
    try {
        const fileName = cleanPath.split('/').pop() || cleanPath;
        const matches = await vscode.workspace.findFiles(`**/${fileName}`, toolExcludeGlob(), 5);
        for (const uri of matches) {
            if (isExcludedUri(uri)) continue;
            const opened = await openAllowed(uri);
            if (opened) return opened;
        }
    } catch {}

    return null;
}

/**
 * Resuelve una ruta provista por el modelo a una URI del workspace.
 * Acepta rutas relativas y absolutas DENTRO del workspace (los modelos a
 * veces mandan la ruta absoluta del proyecto en vez de `src`). Con el sandbox
 * activo (default) rechaza rutas externas y traversal con '..'.
 */
export function resolveWorkspaceUri(targetPath: string): vscode.Uri | null {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) return null;

    const raw = (targetPath || '').trim();
    if (isSensitivePath(raw)) return null;
    const sandbox = workspaceSandboxEnabled();

    if (sandbox && raw.split(/[\\/]/).includes('..')) return null;

    if (path.isAbsolute(raw)) {
        const uri = vscode.Uri.file(raw);
        if (sandbox && !vscode.workspace.getWorkspaceFolder(uri)) return null;
        return uri;
    }

    return vscode.Uri.joinPath(folders[0].uri, raw.replace(/^\.\//, ''));
}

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
    } catch (err: any) {
        vscode.window.showErrorMessage(`Giskard: Error al abrir '${relativePath}': ${err.message}`);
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
    } catch (err: any) {
        view.webview.postMessage({ type: 'toolReadFileResult', id, error: err.message, path: targetPath });
    }
}

export async function handleToolWriteFile(
    view: vscode.WebviewView | undefined,
    targetPath: string,
    content: string,
    id: number
) {
    if (!view) return;
    if (!vscode.workspace.isTrusted) {
        view.webview.postMessage({
            type: 'toolWriteFileResult',
            id,
            error: 'Workspace no confiable: las escrituras están deshabilitadas hasta que confíes en la carpeta (Workspace Trust).',
            path: targetPath
        });
        return;
    }
    try {
        if (isSensitivePath(targetPath)) {
            throw new Error(`Archivo sensible protegido por la política de seguridad: ${targetPath}`);
        }
        const doc = await resolveWorkspaceFile(targetPath);
        if (doc) {
            // Smart-apply: partial edits with anchors; never silently destroy the file
            const result = await applyCodeToDocument(doc, content);
            await doc.save();
            await vscode.window.showTextDocument(doc, { preview: false });
            if (result.applied) {
                view.webview.postMessage({
                    type: 'toolWriteFileResult',
                    id,
                    success: true,
                    path: targetPath,
                    mode: result.mode
                });
            } else if (result.mode === 'noop') {
                view.webview.postMessage({
                    type: 'toolWriteFileResult',
                    id,
                    success: true,
                    path: targetPath,
                    mode: 'noop'
                });
            } else {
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
            await vscode.workspace.fs.writeFile(newUri, enc.encode(content));
            const newDoc = await vscode.workspace.openTextDocument(newUri);
            await vscode.window.showTextDocument(newDoc, { preview: false });
            view.webview.postMessage({
                type: 'toolWriteFileResult',
                id,
                success: true,
                path: targetPath,
                mode: 'new'
            });
        }
    } catch (err: any) {
        view.webview.postMessage({ type: 'toolWriteFileResult', id, error: err.message, path: targetPath });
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
        const doc = await resolveWorkspaceFile(targetPath);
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
    } catch (err: any) {
        view.webview.postMessage({
            type: 'toolEditFileResult',
            id,
            path: targetPath,
            error: err?.message || String(err)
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
    if (!vscode.workspace.isTrusted) {
        view.webview.postMessage({
            type: 'toolExecResult',
            id,
            error: 'Workspace no confiable: la ejecución de comandos está deshabilitada hasta que confíes en la carpeta (Workspace Trust).'
        });
        return;
    }
    try {
        // Wave 058: /exec corre en el cwd del backend; sin cwd explícito,
        // npm/cargo buscan el proyecto equivocado. Igual que autoVerify,
        // mandamos la raíz del workspace abierto.
        // Wave 028: readGiskardEnvelope evita el SyntaxError crudo de res.json()
        // cuando el backend/proxy devuelve HTML o texto.
        const folder = vscode.workspace.workspaceFolders?.[0];
        const res = await fetchWithTimeout(`${getConnectorUrl()}/exec`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Client-Id': getClientId() },
            body: JSON.stringify({
                command,
                args,
                ...(folder?.uri.fsPath ? { cwd: folder.uri.fsPath } : {})
            })
        });
        const data = await readGiskardEnvelope(res);
        if (!data.success) throw new Error(String(data.error || 'Error ejecutando comando'));
        view.webview.postMessage({ type: 'toolExecResult', id, output: data.data });
    } catch (err: any) {
        view.webview.postMessage({ type: 'toolExecResult', id, error: err.message });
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
    } catch (err: any) {
        view.webview.postMessage({ type: 'toolListDirResult', id, error: err.message, path: targetPath });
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
    } catch (err: any) {
        view.webview.postMessage({ type: 'toolSearchResult', id, error: err.message, query });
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
    } catch (err: any) {
        view.webview.postMessage({ type: 'toolGlobResult', id, error: err.message, pattern });
    }
}

// Wave 025: el parser puro vive en core/toolCalls.ts; el adapter re-exporta
// para mantener los call-sites y el drift guard sin cambios.
import type { HostToolCall } from '../core/toolCalls';
export { extractToolCalls, READ_ONLY_ACTIONS, isReadOnlyAction } from '../core/toolCalls';
export type { HostToolCall } from '../core/toolCalls';

/** Fase 2: execute a READ-ONLY tool and return its text result (host-side agent loop) */
export async function executeReadOnlyTool(
    call: HostToolCall,
    options: { maxChars?: number } = {}
): Promise<{ ok: boolean; output: string }> {
    try {
        const action = (call.action || '').toLowerCase();
        if (action === 'opencode_delegate') {
            // Wave 056: subagente OpenCode local de SOLO LECTURA para modelos
            // free-tier (que no se pueden usar desde un cliente externo).
            if (!vscode.workspace.isTrusted) {
                return {
                    ok: false,
                    output: 'Workspace no confiable: la delegación a OpenCode está deshabilitada.'
                };
            }
            const config = vscode.workspace.getConfiguration('giskard-assistant');
            if (!config.get<boolean>('opencodeDelegation.enabled', false)) {
                return {
                    ok: false,
                    output:
                        'Delegación a OpenCode deshabilitada. Activala en Settings → ' +
                        'giskard-assistant.opencodeDelegation.enabled.'
                };
            }
            const prompt = String(call.prompt || call.query || call.content || '').trim();
            if (!prompt) {
                return { ok: false, output: 'opencode_delegate requiere un prompt.' };
            }
            const folder = vscode.workspace.workspaceFolders?.[0];
            if (!folder) {
                return { ok: false, output: 'No hay workspace abierto para delegar.' };
            }
            const model = config.get<string>('opencodeDelegation.model', '') || undefined;
            const seconds = Math.max(
                15,
                Math.min(900, config.get<number>('opencodeDelegation.timeoutSeconds', 180))
            );
            const result = await delegateToOpenCode({
                prompt: prompt.slice(0, 8000),
                directory: folder.uri.fsPath,
                model,
                timeoutMs: seconds * 1000
            });
            if (!result.ok) {
                return { ok: false, output: `Error delegando a OpenCode: ${result.error}` };
            }
            const label = result.model ? `OpenCode (${result.model})` : 'OpenCode';
            return { ok: true, output: `[${label} · solo lectura]\n${result.text}` };
        }
        if (action === 'read_file') {
            if (isSensitivePath(call.path || '')) {
                return {
                    ok: false,
                    output: `Archivo sensible protegido por la política de seguridad: ${call.path}`
                };
            }
            const targetUri = resolveWorkspaceUri(call.path || '');
            if (
                targetUri &&
                isExcludedPath(vscode.workspace.asRelativePath(targetUri, false), getExclusionPatterns())
            ) {
                return {
                    ok: false,
                    output: `Archivo excluido por File Exclusions: ${call.path}`
                };
            }
            const doc = await resolveWorkspaceFile(call.path || '');
            if (!doc) return { ok: false, output: `Archivo no encontrado en el workspace: ${call.path}` };
            if (isExcludedUri(doc.uri)) {
                return {
                    ok: false,
                    output: `Archivo excluido por File Exclusions: ${call.path}`
                };
            }
            const window = readLineWindow(
                doc.getText(),
                call.startLine,
                call.endLine,
                options.maxChars ?? 14000
            );
            if (window.endLine < window.startLine) {
                return {
                    ok: false,
                    output: `Rango fuera del archivo '${call.path}' (total_lines=${window.totalLines}).`
                };
            }
            return { ok: true, output: formatReadWindow(call.path || '', window) };
        }
        if (action === 'list_dir') {
            if (isSensitivePath(call.path || '')) {
                return {
                    ok: false,
                    output: `Directorio sensible protegido por la política de seguridad: ${call.path}`
                };
            }
            const dirUri = resolveWorkspaceUri(call.path || '');
            if (!dirUri || !(await isUriAllowed(dirUri)))
                return {
                    ok: false,
                    output: `Ruta fuera del workspace o no válida: ${call.path || '.'}`
                };
            const entries = await vscode.workspace.fs.readDirectory(dirUri);
            const relDir = vscode.workspace.asRelativePath(dirUri, false);
            const patterns = getExclusionPatterns();
            if (relDir && isExcludedPath(relDir, patterns)) {
                return {
                    ok: false,
                    output: `Directorio excluido por File Exclusions: ${call.path || relDir}`
                };
            }
            const listing = entries
                .filter(
                    ([name]) =>
                        !isExcludedPath(relDir ? `${relDir}/${name}` : name, patterns) &&
                        !isSensitivePath(relDir ? `${relDir}/${name}` : name)
                )
                .map(([name, type]) => (type === vscode.FileType.Directory ? '📁 ' : '📄 ') + name)
                .sort()
                .slice(0, 200)
                .join('\n');
            return { ok: true, output: `Directory \`${call.path || '.'}\`:\n${listing}` };
        }
        if (action === 'search') {
            const q = (call.query || '').toLowerCase();
            const candidates = (await vscode.workspace.findFiles('**/*', toolExcludeGlob(), 400)).filter(
                (uri) => !isExcludedUri(uri) && !isSensitivePath(vscode.workspace.asRelativePath(uri, false))
            );
            const results: string[] = [];
            for (const uri of candidates.slice(0, 200)) {
                if (!(await isUriAllowed(uri))) continue;
                try {
                    const doc = await vscode.workspace.openTextDocument(uri);
                    const text = doc.getText();
                    if (text.length > 200000) continue;
                    const lines = text.split('\n');
                    for (let i = 0; i < lines.length && results.length < 50; i++) {
                        if (lines[i].toLowerCase().includes(q))
                            results.push(`${vscode.workspace.asRelativePath(uri)}:${i + 1}`);
                    }
                } catch {
                    /* skip */
                }
                if (results.length >= 50) break;
            }
            return {
                ok: true,
                output: `Search "${call.query}":\n${results.join('\n') || '(sin resultados)'}`
            };
        }
        if (action === 'glob') {
            const matches = (
                await vscode.workspace.findFiles(call.pattern || '**/*', toolExcludeGlob(), 100)
            ).filter(
                (uri) => !isExcludedUri(uri) && !isSensitivePath(vscode.workspace.asRelativePath(uri, false))
            );
            const files: string[] = [];
            for (const uri of matches) {
                if (!(await isUriAllowed(uri))) continue;
                files.push(vscode.workspace.asRelativePath(uri));
                if (files.length >= 100) break;
            }
            return { ok: true, output: `Glob "${call.pattern}":\n${files.join('\n') || '(sin resultados)'}` };
        }
        return { ok: false, output: `Herramienta no soportada en el bucle agente: ${action}` };
    } catch (err: any) {
        return { ok: false, output: `Error ejecutando ${call.action}: ${err?.message || err}` };
    }
}
