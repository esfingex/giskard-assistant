/**
 * Giskard Assistant VSCode Extension — Célula webview: reparaciones de JSON
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Waves 129/130: reparadores extraídos de chatToolParser.js (gate de 500
 * líneas). Scope global compartido (patrón wave 7b) — carga ANTES de
 * chatToolParser.js.
 */

/**
 * Wave 129: los modelos emiten JSON con saltos de línea LITERALES dentro
 * de los strings (visto en vivo con nemotron-550b: el código de `exec -c`
 * viene con newlines reales → JSON.parse explota → 0 tool calls → el turno
 * "no hace nada"). Re-escapa \n \r \t literales SOLO dentro de strings.
 */
function repairJsonLiteralNewlines(text) {
    var out = '';
    var inString = false;
    for (var i = 0; i < text.length; i++) {
        var ch = text[i];
        if (!inString) {
            if (ch === '"') inString = true;
            out += ch;
            continue;
        }
        if (ch === '\\' && i + 1 < text.length) {
            // escape válido: copiar el par (evita doble-escapar \n ya legítimos)
            out += ch + text[i + 1];
            i++;
            continue;
        }
        if (ch === '"') {
            inString = false;
            out += ch;
            continue;
        }
        if (ch === '\n') {
            out += '\\n';
            continue;
        }
        if (ch === '\r') {
            out += '\\r';
            continue;
        }
        if (ch === '\t') {
            out += '\\t';
            continue;
        }
        out += ch;
    }
    return out;
}

/**
 * Wave 130: write_file con JSON roto por comillas SIN escapar dentro de
 * content (visto en vivo: pyproject.toml de nemotron con
 * "name = "vademecum-extractor""). JSON.parse es imposible ahí; se extraen
 * path y content por delimitadores de campo.
 */
function repairWriteFileBody(body) {
    var pm = body.match(/"path"\s*:\s*"([^"]+?)"/);
    if (!pm) return null;
    var cm = body.match(/"content"\s*:\s*"([\s\S]*)"[\s\S]{0,8}$/);
    return { path: pm[1], content: cm ? cm[1] : '' };
}
