/**
 * Giskard Assistant VSCode Extension — Core: Security Policy Helpers
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Reglas puras (sin vscode) para dos límites que antes se repetían —o
 * faltaban— en los adapters:
 *
 *  1. Archivos sensibles: credenciales, claves y secretos que el agente no
 *     debe leer/listar/buscar ni sobrescribir por accidente.
 *  2. Contención de rutas: un candidato debe quedar dentro del workspace;
 *     `path.relative` evita los falsos positivos de `startsWith`.
 *
 * El adapter que tenga filesystem (toolHandlers/diffHandlers) resuelve el
 * realpath y delega aquí la decisión; este módulo no toca disco.
 */

import * as path from 'path';

/** Nombres exactos que nunca se exponen al agente. */
const SENSITIVE_BASENAMES = new Set([
    '.env',
    '.envrc',
    '.npmrc',
    '.netrc',
    '.git-credentials',
    '.pgpass',
    '.pypirc',
    '.htpasswd',
    'id_rsa',
    'id_dsa',
    'id_ecdsa',
    'id_ed25519',
    'credentials',
    'credentials.json',
    'secrets.json',
    'secrets.yml',
    'secrets.yaml',
    'secrets.toml',
    '.dockercfg',
    'kubeconfig'
]);

/** Extensiones que casi siempre contienen material secreto. */
const SENSITIVE_SUFFIXES = [
    '.pem',
    '.key',
    '.p12',
    '.pfx',
    '.jks',
    '.keystore',
    '.kdbx',
    '.gpg',
    '.asc',
    '.tfstate',
    '.tfstate.backup'
];

/** Carpetas cuyo contenido completo es sensible. */
const SENSITIVE_SEGMENTS = new Set([
    '.ssh',
    '.aws',
    '.gnupg',
    '.kube',
    '.docker',
    '.git-credentials'
]);

/**
 * Segmentos de artefactos/dependencias que el agente no lee. Se comparan
 * por SEGMENTO exacto, no por substring: `out/` ya no bloquea `src/layout/`
 * ni `src/about/`.
 */
const BLOCKED_WORKSPACE_SEGMENTS = new Set(['node_modules', 'dist', 'out', 'target', '.git']);

/** Plantillas de entorno que sí son seguras de leer (no llevan valores reales). */
const SAFE_ENV_TEMPLATE = /^\.env\.(example|sample|template|dist|defaults?)$/i;

/** Service accounts y credenciales cloud con nombre variable. */
const SENSITIVE_PATTERNS = [
    /^service-account.*\.json$/i,
    /^firebase-adminsdk.*\.json$/i,
    /^gcloud.*\.json$/i
];

function normalizedParts(relativePath: string): string[] {
    return String(relativePath || '')
        .replace(/\\/g, '/')
        .replace(/^\.?\//, '')
        .split('/')
        .filter(Boolean)
        .map((part) => part.toLowerCase());
}

/**
 * ¿La ruta (relativa o absoluta) apunta a un archivo/carpeta sensible?
 * Se evalúa el basename y también los segmentos de carpeta (`.ssh/id_x`).
 */
export function isSensitivePath(relativePath: string): boolean {
    const parts = normalizedParts(relativePath);
    if (parts.length === 0) return false;
    const base = parts[parts.length - 1];

    if (parts.some((part) => SENSITIVE_SEGMENTS.has(part))) return true;

    if (base === '.env' || (base.startsWith('.env.') && !SAFE_ENV_TEMPLATE.test(base))) {
        return true;
    }
    if (SENSITIVE_BASENAMES.has(base)) return true;
    if (SENSITIVE_SUFFIXES.some((suffix) => base.endsWith(suffix))) return true;
    if (SENSITIVE_PATTERNS.some((pattern) => pattern.test(base))) return true;

    return false;
}

/**
 * Contención de rutas con `path.relative`: `/repo` no contiene `/repo-evil`.
 * En Windows la comparación es case-insensitive.
 */
export function isPathInside(root: string, candidate: string): boolean {
    const normalize = (value: string) =>
        process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
    const rel = path.relative(normalize(root), normalize(candidate));
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/**
 * ¿La ruta (relativa o absoluta) cae en un directorio de artefactos?
 * Coincidencia por segmento: `src/layout/index.ts` es legible; `out/app.js`
 * y `packages/x/node_modules/y` no.
 */
export function isBlockedWorkspacePath(relativePath: string): boolean {
    return normalizedParts(relativePath).some((part) => BLOCKED_WORKSPACE_SEGMENTS.has(part));
}

/**
 * Política para archivos de reglas del proyecto (AGENTS.md/CLAUDE.md/…):
 * deben resolver DENTRO del workspace real y no ser una ruta sensible.
 * El adapter resuelve el realpath (symlinks) antes de llamar aquí.
 */
export function isAllowedProjectRulePath(
    workspaceRootReal: string,
    candidateReal: string
): boolean {
    return isPathInside(workspaceRootReal, candidateReal) && !isSensitivePath(candidateReal);
}
