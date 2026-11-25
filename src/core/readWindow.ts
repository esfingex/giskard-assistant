/**
 * Giskard Assistant VSCode Extension — Core: Ventana de lectura por líneas
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 057: `read_file` acepta start_line/end_line y devuelve una ventana
 * acotada con números de línea, total y `next_start`. El modelo puede pedir
 * solo la parte relevante en vez de un archivo completo que satura contexto.
 *
 * Puro (sin vscode): el adapter decide el tope de caracteres.
 */

export interface ReadWindow {
    /** Líneas con prefijo `N: `, unidas por \n. */
    text: string;
    startLine: number;
    /** Última línea incluida; startLine - 1 si el rango quedó vacío. */
    endLine: number;
    totalLines: number;
    truncated: boolean;
    nextStart?: number;
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
    const n = Math.floor(Number(value));
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
}

/**
 * Recorta `content` a una ventana de líneas. `maxChars` incluye prefijos y
 * saltos de línea; si una sola línea no entra, se corta esa línea.
 */
export function readLineWindow(
    content: string,
    startLine?: number,
    endLine?: number,
    maxChars = 14000
): ReadWindow {
    const lines = String(content ?? '').split(/\r?\n/);
    const totalLines = lines.length;
    const parsedStart = Number(startLine);
    const start = Number.isFinite(parsedStart) ? Math.max(1, Math.floor(parsedStart)) : 1;
    if (start > totalLines) {
        return {
            text: '',
            startLine: start,
            endLine: start - 1,
            totalLines,
            truncated: false
        };
    }
    const requestedEnd =
        endLine === undefined
            ? totalLines
            : clampInt(endLine, start, Math.max(start, totalLines), totalLines);
    const limit = Math.max(32, Math.floor(maxChars));

    const out: string[] = [];
    let used = 0;
    let last = start - 1;
    for (let n = start; n <= requestedEnd; n++) {
        const prefix = `${n}: `;
        const raw = lines[n - 1] ?? '';
        let rendered = prefix + raw;
        const cost = rendered.length + (out.length > 0 ? 1 : 0);
        if (used + cost > limit) {
            if (out.length === 0) {
                // Una línea gigante: conservar el prefijo y cortar el contenido.
                const room = Math.max(0, limit - prefix.length);
                rendered = prefix + raw.slice(0, room);
                out.push(rendered);
                last = n;
            }
            break;
        }
        out.push(rendered);
        used += cost;
        last = n;
    }

    const truncated = last < requestedEnd;
    return {
        text: out.join('\n'),
        startLine: start,
        endLine: last,
        totalLines,
        truncated,
        nextStart: truncated ? last + 1 : undefined
    };
}

/** Encabezado/pie legibles para el modelo (mismo formato en host y webview). */
export function formatReadWindow(path: string, window: ReadWindow): string {
    if (window.endLine < window.startLine) {
        return `File \`${path}\`: rango fuera del archivo (total_lines=${window.totalLines}).`;
    }
    const footer = window.truncated ? `\n... [truncated: next_start=${window.nextStart}]` : '';
    return (
        `File \`${path}\` (lines ${window.startLine}-${window.endLine} of ${window.totalLines}):\n` +
        '```\n' +
        window.text +
        footer +
        '\n```'
    );
}
