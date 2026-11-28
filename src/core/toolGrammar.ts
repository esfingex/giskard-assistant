/**
 * Giskard Assistant VSCode Extension — Core: scanner de gramáticas nativas de tool calls
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 110: DeepSeek (DSML) y la familia GLM emiten tool calls como TEXTO en
 * el canal de contenido ("tool-call grammar leakage") en vez del contrato
 * OpenAI estructurado (delta.tool_calls). El loop los tragaba: el modelo
 * narraba su intento, emitía el call en su gramática nativa, y el turno
 * moría sin ejecutar nada.
 *
 * Gramáticas cubiertas (referencias: parsers "glm45" de vLLM/SGLang y el
 * gateway magpie #906):
 * - DeepSeek DSML: invoke con name citado + tags internos con name="k".
 *   Usa la barra completa U+FF5C; toleramos ASCII por si el proveedor la
 *   normaliza.
 * - GLM nativo: nombre tras el tag de apertura + pares arg_key/arg_value,
 *   cierre opcional (respuestas cortadas por finish_reason=length), calls
 *   paralelos consecutivos, variante sin newlines de GLM-4.7/5 y calls de
 *   cero argumentos.
 *
 * Regla de valores (idéntica a los parsers de referencia): los strings
 * viajan SIN comillas; los no-string van JSON-encoded. Se intenta
 * JSON.parse y si falla queda el texto crudo.
 *
 * NOTA de implementación: los tags se construyen por concatenación para no
 * meter la gramática cruda en este archivo (leakage de gramática dentro de
 * la gramática).
 */

import type { HostToolCall } from './toolCalls';

const T_OPEN = '<' + 'tool_call' + '>';
const T_CLOSE = '</' + 'tool_call' + '>';
const AK = '<' + 'arg_key' + '>';
const AK_CLOSE = '</' + 'arg_key' + '>';
const AV = '<' + 'arg_value' + '>';
const AV_CLOSE = '</' + 'arg_value' + '>';

/** DSML invoke: nombre citado; cuerpo con tags internos de parámetros. */
const DSML_INVOKE = new RegExp(
    '<\\s*[｜|]\\s*DSML[｜|]\\s*invoke\\s+name\\s*=\\s*"([^"]+)"\\s*>([\\s\\S]*?)<\\s*/\\s*[｜|]\\s*DSML[｜|]\\s*invoke\\s*>',
    'g'
);

/** Tag interno DSML genérico (parameter/arg/…) con name="k" y cuerpo v. */
const DSML_PARAM = new RegExp(
    '<\\s*[｜|]\\s*DSML[｜|]\\s*(\\w+)[^>]*?name\\s*=\\s*"([^"]+)"\\s*>([\\s\\S]*?)<\\s*/\\s*[｜|]\\s*DSML[｜|]\\s*\\1\\s*>',
    'g'
);

/** Bloque GLM con pares; cierre opcional para tolerar cortes (wave 075). */
const GLM_BLOCK = new RegExp(
    T_OPEN + '\\s*([^\\s<{][^<\\n]*?)?\\s*(' + AK + '[\\s\\S]*?)(?:' + T_CLOSE + '|$)',
    'g'
);
const GLM_PAIR = new RegExp(AK + '([\\s\\S]*?)' + AK_CLOSE + '\\s*' + AV + '([\\s\\S]*?)' + AV_CLOSE, 'g');

/** GLM cero-argumentos: nombre directo al cierre. */
const GLM_ZERO = new RegExp(T_OPEN + '\\s*([a-zA-Z0-9_.\\-]+)\\s*' + T_CLOSE, 'g');

/** JSON envuelto en el tag GLM (formato que enseña promptBuilder). */
const JSON_IN_TAG = new RegExp(T_OPEN + '\\s*(\\{[\\s\\S]*?\\})\\s*' + T_CLOSE, 'g');

/**
 * Wave 130: write_file con JSON roto por comillas SIN escapar dentro de
 * content (visto en vivo: pyproject.toml de nemotron). JSON.parse es
 * imposible; se extraen path/content por delimitadores de campo.
 */
export function repairWriteFileBody(body: string): { path: string; content: string } | null {
    const pm = body.match(/"path"\s*:\s*"([^"]+?)"/);
    if (!pm) return null;
    const cm = body.match(/"content"\s*:\s*"([\s\S]*)"[\s\S]{0,8}$/);
    return { path: pm[1], content: cm ? cm[1] : '' };
}

/** Coerción de valor: JSON si parsea (número, bool, objeto), crudo si no. */
function coerceValue(raw: string): unknown {
    const trimmed = raw.trim();
    if (!trimmed) return '';
    try {
        return JSON.parse(trimmed);
    } catch {
        return raw;
    }
}

function asStr(value: unknown): string | undefined {
    return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** Línea 1-based opcional; basura → undefined (semántica de toolCalls.ts). */
function optionalLine(value: unknown): number | undefined {
    const n = Math.floor(Number(value));
    return Number.isFinite(n) ? n : undefined;
}

/** Mapea (tool, args) al shape del loop; descarta calls sin nombre. */
export function hostCallFromArgs(tool: string, args: Record<string, unknown>): HostToolCall | null {
    const action = (tool || '').trim();
    if (!action) return null;
    return {
        action,
        path: asStr(args.path),
        query: asStr(args.query),
        pattern: asStr(args.pattern),
        command: asStr(args.command),
        args: Array.isArray(args.args) ? args.args.map((x) => String(x)) : undefined,
        content: asStr(args.content),
        prompt: asStr(args.prompt),
        url: asStr(args.url),
        sessionId: asStr(args.session_id ?? args.sessionId),
        startLine: optionalLine(args.start_line ?? args.startLine),
        endLine: optionalLine(args.end_line ?? args.endLine)
    };
}

/**
 * Extrae tool calls en gramáticas nativas de texto. Devuelve [] si el texto
 * no contiene ninguna — el caller sigue con los formatos JSON existentes.
 */
export function extractNativeGrammarCalls(text: string): HostToolCall[] {
    const calls: HostToolCall[] = [];
    if (!text) return calls;

    // 1. DeepSeek DSML
    let m: RegExpExecArray | null;
    let p: RegExpExecArray | null;
    DSML_INVOKE.lastIndex = 0;
    while ((m = DSML_INVOKE.exec(text)) !== null) {
        const tool = m[1];
        const body = m[2];
        const args: Record<string, unknown> = {};
        DSML_PARAM.lastIndex = 0;
        while ((p = DSML_PARAM.exec(body)) !== null) {
            const key = p[2];
            if (!(key in args)) args[key] = coerceValue(p[3]);
        }
        const call = hostCallFromArgs(tool, args);
        if (call) calls.push(call);
    }
    if (calls.length > 0) return calls;

    // 2. GLM nativo con pares arg_key/arg_value
    let g: RegExpExecArray | null;
    GLM_BLOCK.lastIndex = 0;
    while ((g = GLM_BLOCK.exec(text)) !== null) {
        const tool = (g[1] || '').trim();
        if (!tool) continue;
        const args: Record<string, unknown> = {};
        GLM_PAIR.lastIndex = 0;
        while ((p = GLM_PAIR.exec(g[2])) !== null) {
            const key = p[1].trim();
            if (!(key in args)) args[key] = coerceValue(p[2]);
        }
        const call = hostCallFromArgs(tool, args);
        if (call) calls.push(call);
    }
    if (calls.length > 0) return calls;

    // 3. GLM cero-argumentos
    GLM_ZERO.lastIndex = 0;
    while ((g = GLM_ZERO.exec(text)) !== null) {
        const call = hostCallFromArgs(g[1], {});
        if (call) calls.push(call);
    }
    return calls;
}

/** Bloques JSON envueltos en el tag GLM: devuelve objetos crudos sin mapear. */
export function extractJsonTagCalls(text: string): Array<Record<string, unknown>> {
    const out: Array<Record<string, unknown>> = [];
    if (!text) return out;
    let j: RegExpExecArray | null;
    JSON_IN_TAG.lastIndex = 0;
    while ((j = JSON_IN_TAG.exec(text)) !== null) {
        try {
            const obj = JSON.parse(j[1]);
            if (obj && typeof obj === 'object') out.push(obj);
        } catch {
            /* ignore malformed */
        }
    }
    return out;
}

/** ¿El texto contiene gramática nativa? (para logs/diagnósticos, sin extraer). */
export function hasNativeGrammar(text: string): boolean {
    if (!text) return false;
    return /[｜|]\s*DSML[｜|]\s*invoke/.test(text) || T_OPEN_LOOSE.test(text);
}

const T_OPEN_LOOSE = new RegExp(T_OPEN, 'i');
