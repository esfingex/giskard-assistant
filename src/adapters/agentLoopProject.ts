/**
 * Giskard Assistant VSCode Extension — Adapter: Reglas y memoria del proyecto
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 061: extraído de agentLoop.ts para mantener el adapter del loop por
 * debajo de 500 líneas. Carga AGENTS.md/CLAUDE.md/.cursorrules/README.md/
 * .giskard/instructions.md (con realpath + política de secretos) y la memoria
 * nativa de backend local.
 */

import * as vscode from 'vscode';
import * as fs from 'fs';
import {
    GiskardResponse,
    fetchWithTimeout,
    getClientId,
    getConnectorUrl,
    getExclusionPatterns
} from '../core/api';
import { isExcludedPath } from '../core/exclusions';
import { isAllowedProjectRulePath } from '../core/security';

// ── Caché de memoria de proyecto (60s) ────────────────────────────────────────
let _projectMemoryCache: { at: number; text: string | null } | null = null;

/**
 * Lee las reglas del proyecto abierto (AGENTS.md, CLAUDE.md, .cursorrules,
 * README.md) y las devuelve como bloque de texto acotado para inyectar
 * en el system header. Sin archivos de reglas devuelve ''.
 */
export async function loadProjectRules(): Promise<string> {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) return '';
    const root = folders[0].uri;
    // Sin realpath no podemos distinguir un archivo de reglas legítimo de un
    // symlink a ~/.ssh o a un .env: se falla cerrado en esquemas no-file.
    if (root.scheme !== 'file') return '';
    const rootReal = await fs.promises.realpath(root.fsPath).catch(() => null);
    if (!rootReal) return '';
    // Wave 040: .giskard/instructions.md = instrucciones PERSONALIZADAS del
    // operador (conducta/formato a medida) — se inyectan junto a las reglas.
    const names = ['AGENTS.md', 'CLAUDE.md', '.cursorrules', 'README.md', '.giskard/instructions.md'];
    const patterns = getExclusionPatterns();
    const parts: string[] = [];
    for (const n of names) {
        try {
            const uri = vscode.Uri.joinPath(root, n);
            if (isExcludedPath(vscode.workspace.asRelativePath(uri, false), patterns)) continue;
            // Wave 052: el contenido de estos archivos viaja al modelo remoto.
            // Un symlink dentro del repo podía apuntar a ~/.ssh/id_rsa o a un
            // .env externo; se lee el destino real solo si queda dentro del
            // workspace real y no es una ruta sensible.
            const real = await fs.promises.realpath(uri.fsPath);
            if (!isAllowedProjectRulePath(rootReal, real)) continue;
            const data = await vscode.workspace.fs.readFile(vscode.Uri.file(real));
            const text = new TextDecoder().decode(data);
            const capped = text.slice(0, 2500);
            if (capped.trim()) parts.push(`-- ${n} --\n${capped}`);
        } catch {
            /* el archivo no existe, o su destino no es legible */
        }
    }
    return parts.join('\n\n');
}

/**
 * Req 5 (wave 012): lee la memoria nativa del proyecto (memorias y
 * decisiones recientes) desde backend local para continuidad de sesion.
 * Cacheada 60s.
 */
export async function fetchProjectMemory(): Promise<string | null> {
    const now = Date.now();
    if (_projectMemoryCache && now - _projectMemoryCache.at < 60000) {
        return _projectMemoryCache.text;
    }
    const wsName = vscode.workspace.workspaceFolders?.[0]?.name || '';
    if (!wsName) {
        return null;
    }
    try {
        const url = `${getConnectorUrl()}/memory/graph?filter=project:${encodeURIComponent(wsName)}&limit=3`;
        const res = await fetchWithTimeout(url, { headers: { 'X-Client-Id': getClientId() } }, 8000).catch(
            () => null
        );
        if (!res || !res.ok) {
            _projectMemoryCache = { at: now, text: null };
            return null;
        }
        type GraphNodes = { nodes?: Array<{ kind?: string; title?: string; content?: string }> };
        const data: GiskardResponse<GraphNodes> | null = await res.json().catch(() => null);
        const nodes = data && data.data && data.data.nodes;
        if (!Array.isArray(nodes) || nodes.length === 0) {
            _projectMemoryCache = { at: now, text: null };
            return null;
        }
        const lines = nodes
            .map(
                (n: { kind?: string; title?: string; content?: string }) =>
                    `- [${n.kind}] ${n.title ? n.title + ': ' : ''}${n.content}`
            )
            .join('\n');
        _projectMemoryCache = { at: now, text: lines };
        return lines;
    } catch {
        _projectMemoryCache = { at: now, text: null };
        return null;
    }
}
