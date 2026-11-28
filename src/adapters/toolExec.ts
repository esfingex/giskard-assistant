/**
 * Giskard Assistant VSCode Extension — Adapter: exec del agente
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 128: extraído de toolHandlers.ts (gate de 500 líneas). Ejecución
 * enjaulada (bwrap) con ruteo automático de Python al venv del workspace.
 */

import * as vscode from 'vscode';
import { buildSandboxExec, findBwrap } from '../core/execSandbox';
import { snapshotTree, describeDelta, diffSnapshots } from '../core/workspaceSnapshot';
import { appendAppLog } from '../core/appLog';
import { normalizeExec, resolveExecCwd, runLocalCommand, routePython } from '../core/localExec';
import { errMsg } from '../core/errMsg';
import { policyDenied } from './toolPolicyGate';

export async function handleToolExec(
    view: vscode.WebviewView | undefined,
    command: string,
    args: string[],
    id: number
) {
    if (!view) return;
    if (policyDenied(view, 'exec', 'toolExecResult', id, { command })) return;
    // Wave 128: re-enrutado de python al venv del workspace + rechazo de
    // código inline aplanado (la disciplina no se enseña, se automatiza).
    const routed = routePython(
        command,
        args || [],
        resolveExecCwd(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath)
    );
    if (routed.error) {
        view.webview.postMessage({ type: 'toolExecResult', id, command, error: routed.error });
        return;
    }
    command = routed.argv[0];
    args = routed.argv.slice(1);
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
