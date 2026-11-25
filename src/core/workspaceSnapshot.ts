/**
 * Giskard Assistant VSCode Extension — Core: estado del workspace
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 084: después de un comando con efectos (mkdir, pip install -r, un
 * script que escribe), el modelo necesita VER qué pasó en disco y no suponerlo
 * (en la corrida real inventó un `requirements.txt` que no existía). Se toma
 * un snapshot barato antes y después, y se le devuelve el delta.
 */

import { promises as fs } from 'fs';
import * as path from 'path';

/** Directorios que se listan pero no se recorren (evita node_modules, venvs…). */
const NO_DESCEND = new Set([
    'node_modules',
    '.git',
    'dist',
    'out',
    'target',
    '.venv',
    'venv',
    '__pycache__',
    '.next',
    'build',
    'coverage'
]);

export type Snapshot = Map<string, string>;

export interface WorkspaceDelta {
    created: string[];
    modified: string[];
    deleted: string[];
    truncated: boolean;
}

export interface SnapshotOptions {
    maxDepth?: number;
    maxEntries?: number;
}

/**
 * Snapshot barato: ruta relativa → "size:mtime". No desciende en directorios
 * pesados, así `venv/` aparece como creado sin recorrer sus miles de archivos.
 */
export async function snapshotTree(root: string, options: SnapshotOptions = {}): Promise<Snapshot> {
    const maxDepth = options.maxDepth ?? 2;
    const maxEntries = options.maxEntries ?? 1500;
    const out: Snapshot = new Map();
    let count = 0;

    async function walk(dir: string, depth: number): Promise<void> {
        if (count >= maxEntries || depth > maxDepth) return;
        let entries;
        try {
            entries = await fs.readdir(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            if (count >= maxEntries) return;
            const abs = path.join(dir, entry.name);
            const rel = path.relative(root, abs);
            count++;
            if (entry.isDirectory()) {
                out.set(rel, 'dir');
                if (!NO_DESCEND.has(entry.name)) await walk(abs, depth + 1);
            } else {
                try {
                    const st = await fs.stat(abs);
                    out.set(rel, `${st.size}:${Math.floor(st.mtimeMs)}`);
                } catch {
                    out.set(rel, 'file');
                }
            }
        }
    }

    await walk(root, 1);
    return out;
}

/** Diff legible entre dos snapshots del mismo root. */
export function diffSnapshots(before: Snapshot, after: Snapshot, maxList = 12): WorkspaceDelta {
    const created: string[] = [];
    const modified: string[] = [];
    const deleted: string[] = [];
    for (const [rel, sig] of after) {
        if (!before.has(rel)) created.push(rel);
        else if (before.get(rel) !== sig) modified.push(rel);
    }
    for (const rel of before.keys()) if (!after.has(rel)) deleted.push(rel);
    const sortTrim = (list: string[]) => list.sort().slice(0, maxList);
    return {
        created: sortTrim(created),
        modified: sortTrim(modified),
        deleted: sortTrim(deleted),
        truncated: created.length > maxList || modified.length > maxList || deleted.length > maxList
    };
}

/** Texto corto para inyectar en el resultado de la tool. */
export function describeDelta(delta: WorkspaceDelta): string {
    if (!delta.created.length && !delta.modified.length && !delta.deleted.length) return '';
    const parts: string[] = [];
    if (delta.created.length) parts.push(`creados: ${delta.created.join(', ')}`);
    if (delta.modified.length) parts.push(`modificados: ${delta.modified.join(', ')}`);
    if (delta.deleted.length) parts.push(`borrados: ${delta.deleted.join(', ')}`);
    return `\n\n[workspace tras el comando] ${parts.join(' · ')}${delta.truncated ? ' …' : ''}`;
}
