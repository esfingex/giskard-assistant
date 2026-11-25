/**
 * Giskard Assistant VSCode Extension — Core: tipo de archivo por extensión
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 067: el agente no debe intentar leer binarios (PDF, imágenes, zips…)
 * como texto. Un PDF de 20 MB enviado al modelo hace que el proveedor corte
 * la conexión y el loop reintente; devolvemos un error claro.
 */

const BINARY_EXTENSIONS = new Set([
    '.pdf',
    '.png',
    '.jpg',
    '.jpeg',
    '.gif',
    '.webp',
    '.bmp',
    '.ico',
    '.tif',
    '.tiff',
    '.zip',
    '.gz',
    '.tgz',
    '.bz2',
    '.xz',
    '.7z',
    '.rar',
    '.tar',
    '.mp3',
    '.wav',
    '.ogg',
    '.flac',
    '.mp4',
    '.mkv',
    '.webm',
    '.avi',
    '.mov',
    '.exe',
    '.dll',
    '.so',
    '.dylib',
    '.bin',
    '.dat',
    '.parquet',
    '.sqlite',
    '.sqlite3',
    '.db',
    '.woff',
    '.woff2',
    '.ttf',
    '.otf',
    '.eot'
]);

export function isBinaryPath(filePath: string): boolean {
    const clean = String(filePath || '')
        .toLowerCase()
        .trim();
    const dot = clean.lastIndexOf('.');
    if (dot < 0) return false;
    return BINARY_EXTENSIONS.has(clean.slice(dot));
}
