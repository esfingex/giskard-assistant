/**
 * Giskard Assistant VSCode Extension — Adapter: Tools read-only del loop host
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 061: extraído de toolHandlers.ts. Ejecuta read_file/list_dir/search/glob
 * y la delegación read-only a OpenCode sin pasar por el webview.
 */

import * as vscode from 'vscode';
import { getExclusionPatterns } from '../core/api';
import { isExcludedPath } from '../core/exclusions';
import { isSensitivePath } from '../core/security';
import { isBinaryPath } from '../core/fileKind';
import type { HostToolCall } from '../core/toolCalls';
import { delegateToOpenCode } from '../core/opencodeDelegation';
import { endDelegation, startDelegation } from '../core/delegationLog';
import { formatReadWindow, readLineWindow } from '../core/readWindow';
import {
    isExcludedUri,
    isUriAllowed,
    resolveWorkspaceFile,
    resolveWorkspaceUri,
    toolExcludeGlob
} from './toolWorkspace';
import { errMsg } from '../core/errMsg';
import { fetchPageText, searchWeb, searxngUrlFromSettings } from '../core/webSearch';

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
            const delId = startDelegation(prompt, model);
            const result = await delegateToOpenCode({
                prompt: prompt.slice(0, 8000),
                directory: folder.uri.fsPath,
                model,
                timeoutMs: seconds * 1000,
                sessionID: call.sessionId
            });
            if (!result.ok) {
                endDelegation(delId, 'error', result.sessionID);
                return { ok: false, output: `Error delegando a OpenCode: ${result.error}` };
            }
            endDelegation(delId, 'ok', result.sessionID, (result.text || '').length);
            const label = result.model ? `OpenCode (${result.model})` : 'OpenCode';
            // Wave 117: el sessionID viaja en la salida para que el modelo
            // pueda CONTINUAR la sesión (multi-turno) con args.sessionId.
            const sessionTag = result.sessionID ? ` · ses ${result.sessionID}` : '';
            return { ok: true, output: `[${label} · solo lectura${sessionTag}]\n${result.text}` };
        }
        if (action === 'read_file') {
            if (isSensitivePath(call.path || '')) {
                return {
                    ok: false,
                    output: `Archivo sensible protegido por la política de seguridad: ${call.path}`
                };
            }
            if (isBinaryPath(call.path || '')) {
                return {
                    ok: false,
                    output: `Archivo binario (${call.path}): no se lee como texto. Usá una herramienta externa (pdfplumber/OCR) o pedí el script para procesarlo.`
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
        if (action === 'get_diagnostics') {
            // Wave 125: ojos sobre el panel Problemas — el modelo ve los
            // diagnósticos del editor (tsc/eslint/pylance…), corrige y
            // vuelve a mirar: lazo cerrado editor-nativo.
            const all = vscode.languages.getDiagnostics();
            const lines: string[] = [];
            let count = 0;
            for (const [uri, diags] of all) {
                for (const d of diags) {
                    if (
                        d.severity !== vscode.DiagnosticSeverity.Error &&
                        d.severity !== vscode.DiagnosticSeverity.Warning
                    )
                        continue;
                    const rel = vscode.workspace.asRelativePath(uri);
                    lines.push(
                        `${rel}:${d.range.start.line + 1} [${d.severity === vscode.DiagnosticSeverity.Error ? 'ERROR' : 'WARN'}] ${d.message.slice(0, 160)} (${d.source || 'ls'})`
                    );
                    count++;
                    if (count >= 40) break;
                }
                if (count >= 40) break;
            }
            return {
                ok: true,
                output:
                    count === 0
                        ? 'Panel Problemas: sin errores ni warnings. ✓'
                        : `Diagnósticos del editor (${count}, tope 40):\n${lines.join('\n')}`
            };
        }
        if (action === 'web_search') {
            // Wave 112: búsqueda en SearXNG local (sin API keys)
            const results = await searchWeb(call.query || '', {
                maxResults: 8,
                searxngUrl: searxngUrlFromSettings()
            });
            const out = results.map((r) => `• ${r.title}\n  ${r.url}\n  ${r.snippet}`).join('\n\n');
            return {
                ok: true,
                output: `Web search "${call.query}":\n${out || '(sin resultados)'}`
            };
        }
        if (action === 'web_fetch') {
            const text = await fetchPageText(String(call.url || call.query || ''), options.maxChars);
            return { ok: true, output: text || '(página vacía)' };
        }
        return { ok: false, output: `Herramienta no soportada en el bucle agente: ${action}` };
    } catch (err: unknown) {
        return { ok: false, output: `Error ejecutando ${call.action}: ${errMsg(err)}` };
    }
}
