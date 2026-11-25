/**
 * Giskard Assistant VSCode Extension — Adapter: Resolución y sandbox del workspace
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 061: extraído de toolHandlers.ts. Contiene la política de rutas
 * (realpath, sandbox, exclusiones, secretos) que comparten read/write/search
 * y el bucle agéntico.
 */

import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { getExclusionPatterns } from '../core/api';
import { buildExcludeGlob, isExcludedPath } from '../core/exclusions';
import { isBlockedWorkspacePath, isPathInside, isSensitivePath } from '../core/security';
import { DEFAULT_EXCLUDE_DIRS } from '../core/constants';

/** Glob de exclusión dinámico: defaults + directorios simples configurados por el usuario. */
export function toolExcludeGlob(): string {
    return buildExcludeGlob(getExclusionPatterns(), DEFAULT_EXCLUDE_DIRS);
}

/** ¿La URI cae en una exclusión activa? Se evalúa contra la ruta relativa al workspace. */
export function isExcludedUri(uri: vscode.Uri): boolean {
    return isExcludedPath(vscode.workspace.asRelativePath(uri, false), getExclusionPatterns());
}

/** Sandbox activo (default ON). Es la única fuente para las tools del agente. */
function workspaceSandboxEnabled(): boolean {
    return vscode.workspace.getConfiguration('giskard-assistant').get<boolean>('workspaceSandbox', true);
}

/** Wave 065: raíces extra permitidas (absolutas, ya saneadas por el handler). */
function allowedWriteRoots(): string[] {
    const raw = vscode.workspace.getConfiguration('giskard-assistant').get<string[]>('allowedWriteRoots', []);
    return (Array.isArray(raw) ? raw : []).filter(
        (p) => typeof p === 'string' && p.trim() && path.isAbsolute(p)
    );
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
    const roots = [...(folders || []).map((folder) => folder.uri.fsPath), ...allowedWriteRoots()].filter(
        (root) => root && !isSensitivePath(root)
    );
    if (roots.length === 0) return false;

    const candidate = await realPathForCandidate(uri.fsPath);
    for (const root of roots) {
        const realRoot = await fs.promises.realpath(root).catch(() => path.resolve(root));
        if (isPathInside(realRoot, candidate)) return true;
    }
    return false;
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

export async function resolveWorkspaceFile(
    targetPath: string,
    options: { exact?: boolean } = {}
): Promise<vscode.TextDocument | null> {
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

    // 3. Fallback search via findFiles excluding build/dependency dirs.
    //    Wave 062: write/edit usan exact=true — buscar por basename podía
    //    aplicar el contenido a OTRO archivo con el mismo nombre.
    if (!options.exact) {
        try {
            const fileName = cleanPath.split('/').pop() || cleanPath;
            const matches = await vscode.workspace.findFiles(`**/${fileName}`, toolExcludeGlob(), 5);
            for (const uri of matches) {
                if (isExcludedUri(uri)) continue;
                const opened = await openAllowed(uri);
                if (opened) return opened;
            }
        } catch {}
    }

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
        // Wave 065: la decisión de sandbox/realpath se toma en isUriAllowed/
        // canWriteWorkspacePath (async). Acá solo se construye la URI.
        return vscode.Uri.file(raw);
    }

    return vscode.Uri.joinPath(folders[0].uri, raw.replace(/^\.\//, ''));
}
