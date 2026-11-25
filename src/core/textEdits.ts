/**
 * Giskard Assistant VSCode Extension — Core: Reemplazos de texto (edit_file)
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 033: los agentes piden ediciones quirúrgicas (old_text exacto →
 * new_text), como los editores de reference (Claude/Codex). Semántica
 * pura y honesta: el old_text debe existir — 0 ocurrencias o N>1 sin
 * replaceAll son ERROR con el recuento, nunca adivinanza del reemplazo.
 */

export interface TextReplacementResult {
    newContent: string;
    /** Cuántas veces aparecía old_text (0 = no encontrado). */
    occurrences: number;
    ok: boolean;
    error?: string;
}

/**
 * Reemplazo por old_text exacto (coincidencia byte-a-byte, sin trim ni
 * normalización de indentación). Con `replaceAll` reemplaza TODAS las
 * ocurrencias; sin él exige EXACTAMENTE UNA (claase Claude/Codex).
 */
export function applyTextReplacement(
    content: string,
    oldText: string,
    newText: string,
    replaceAll = false
): TextReplacementResult {
    if (!oldText || !oldText.length) {
        return {
            newContent: content,
            occurrences: 0,
            ok: false,
            error: 'old_text vacío — prove el bloque exacto a reemplazar'
        };
    }
    if (oldText === newText) {
        return {
            newContent: content,
            occurrences: content.includes(oldText) ? countOccurrences(content, oldText) : 0,
            ok: false,
            error: 'old_text === new_text — la edición no cambia nada (noop)'
        };
    }

    const occurrences = countOccurrences(content, oldText);
    if (occurrences === 0) {
        return {
            newContent: content,
            occurrences: 0,
            ok: false,
            error:
                'old_text NO se encontró (exacto, byte a byte): revisá indentación y saltos de línea — ' +
                'una líneaindentada con espacios ≠ tabs tapa el match. Leé el archivo antes de editarlo.'
        };
    }
    if (occurrences > 1 && !replaceAll) {
        return {
            newContent: content,
            occurrences,
            ok: false,
            error: `old_text aparece ${occurrences} veces — prove más contexto en el bloque o classify replaceAll: true`
        };
    }
    return { newContent: replaceAllOccurrences(content, oldText, newText), occurrences, ok: true };
}

export function countOccurrences(haystack: string, needle: string): number {
    if (!needle.length) return 0;
    let count = 0;
    let index = haystack.indexOf(needle);
    while (index !== -1) {
        count++;
        index = haystack.indexOf(needle, index + needle.length);
    }
    return count;
}

function replaceAllOccurrences(haystack: string, needle: string, replacement: string): string {
    return haystack.split(needle).join(replacement);
}
