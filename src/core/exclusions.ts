/**
 * Giskard Assistant VSCode Extension — Workspace Path Exclusions
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Matcher puro para los patrones de "File Exclusions & Gitignore".
 * Semántica tipo gitignore acotada al workspace:
 *   - `node_modules`        → cualquier segmento con ese nombre
 *   - `*.log`               → cualquier archivo que matchee el glob
 *   - `src/generated`       → esa ruta y todo su contenido
 *   - Glob con doble asterisco → cualquier nivel (p. ej. temp)
 *   - `!src/generated/x.ts` → re-incluye (la última coincidencia gana)
 *
 * No importa `vscode` a propósito: es testeable con `node:test`.
 */

/** Normaliza una ruta relativa al workspace a forward slashes, sin `./` ni `/` final. */
export function normalizeRelPath(relPath: string): string {
    return relPath
        .replace(/\\/g, '/')
        .replace(/^\.?\//, '')
        .replace(/\/+$/, '');
}

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Convierte un glob simple (`*`, `**`, `?`, `{a,b}`) a RegExp anclada. */
function globToRegExp(glob: string): RegExp {
    let source = '';
    for (let i = 0; i < glob.length; i++) {
        const ch = glob[i];
        if (ch === '*') {
            if (glob[i + 1] === '*') {
                source += '.*';
                i++;
                if (glob[i + 1] === '/') {
                    source += '/?';
                    i++;
                }
            } else {
                source += '[^/]*';
            }
        } else if (ch === '?') {
            source += '[^/]';
        } else if (ch === '[') {
            const end = glob.indexOf(']', i + 1);
            if (end !== -1) {
                let body = glob.slice(i + 1, end);
                const negated = body.startsWith('!') || body.startsWith('^');
                if (negated) body = body.slice(1);
                source += `[${negated ? '^' : ''}${body.replace(/\\/g, '\\\\')}]`;
                i = end;
            } else {
                source += '\\[';
            }
        } else if (ch === '{') {
            const end = glob.indexOf('}', i);
            if (end !== -1) {
                const alternatives = glob
                    .slice(i + 1, end)
                    .split(',')
                    .map((part) => escapeRegExp(part.trim()))
                    .filter(Boolean);
                source += '(?:' + alternatives.join('|') + ')';
                i = end;
            } else {
                source += '\\{';
            }
        } else {
            source += escapeRegExp(ch);
        }
    }
    return new RegExp('^' + source + '$');
}

function matchesPattern(relPath: string, pattern: string): boolean {
    const normalized = normalizeRelPath(pattern);
    if (!normalized) return false;

    const hasSlash = normalized.includes('/');
    const hasGlob = /[*?[\]{}]/.test(normalized);

    if (!hasSlash) {
        const segments = relPath.split('/');
        if (hasGlob) {
            const re = globToRegExp(normalized);
            return segments.some((segment) => re.test(segment));
        }
        return segments.includes(normalized);
    }

    // Patrón con `/`: probar la ruta completa y cada ancestro (directorio).
    const re = globToRegExp(normalized);
    const parts = relPath.split('/');
    for (let i = 1; i <= parts.length; i++) {
        if (re.test(parts.slice(0, i).join('/'))) return true;
    }
    return false;
}

/**
 * ¿La ruta relativa cae en alguna exclusión? La última coincidencia gana,
 * así `!patrón` puede re-incluir un archivo.
 */
export function isExcludedPath(relPath: string, patterns: string[]): boolean {
    const normalized = normalizeRelPath(relPath);
    if (!normalized) return false;

    let excluded = false;
    for (const raw of patterns) {
        const negated = raw.startsWith('!');
        const pattern = normalizeRelPath(negated ? raw.slice(1) : raw);
        if (!pattern) continue;
        if (matchesPattern(normalized, pattern)) excluded = !negated;
    }
    return excluded;
}

/**
 * Construye un glob de exclusión para `workspace.findFiles` con los
 * directorios simples (sin globs ni `/`). Los patrones complejos se aplican
 * después con `isExcludedPath`; esto solo evita enumerar directorios pesados.
 */
export function buildExcludeGlob(patterns: string[], defaults: string[]): string {
    const negations = patterns
        .filter((pattern) => pattern.startsWith('!'))
        .map((pattern) => normalizeRelPath(pattern.slice(1)).replace(/^\*\*\//, ''))
        .filter(Boolean);
    const reIncluded = (dir: string): boolean =>
        negations.some((pattern) => pattern === dir || pattern.startsWith(`${dir}/`));

    const simpleDirs = patterns
        .filter(
            (pattern) => !pattern.startsWith('!') && !pattern.includes('/') && !/[*?[\]{},]/.test(pattern)
        )
        .map((pattern) => normalizeRelPath(pattern))
        .filter(Boolean);
    const all = [...new Set([...defaults, ...simpleDirs])].filter((dir) => !reIncluded(dir));
    if (all.length === 0) return '';
    return `**/{${all.join(',')}}/**`;
}
