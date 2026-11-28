/**
 * Giskard Assistant VSCode Extension — Core: Parser de tool calls (host-side)
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 025: el parser ya no vive en el adapter de toolsHandlers (que depende
 * de vscode): el bucle agéntico puro (core/agentLoopCore.ts) lo necesita.
 * Semántica idéntica a la pre-extracción; toolHandlers.ts re-exporta para
 * no mover los call-sites.
 */

import { extractJsonTagCalls, extractNativeGrammarCalls, hostCallFromArgs } from './toolGrammar';

export interface HostToolCall {
    action: string;
    path?: string;
    query?: string;
    pattern?: string;
    command?: string;
    args?: string[];
    content?: string;
    /** Wave 056: tarea para `opencode_delegate`. */
    prompt?: string;
    /** Wave 112: URL para web_fetch. */
    url?: string;
    /** Wave 117: sessionId de OpenCode para CONTINUAR una delegación previa. */
    sessionId?: string;
    /** Wave 057: ventana de lectura 1-based (inclusive). */
    startLine?: number;
    endLine?: number;
}

/** Convierte start_line/end_line a número; basura → undefined. */
function optionalLine(value: unknown): number | undefined {
    const n = Math.floor(Number(value));
    return Number.isFinite(n) ? n : undefined;
}

/** Fase 2: host-side tool call parser — mirrors media/chatUtils.js parseToolCalls for the agent loop */
export function extractToolCalls(text: string): HostToolCall[] {
    const calls: HostToolCall[] = [];
    if (!text) return calls;

    /**
     * Wave 110: mapeo compartido de objetos crudos {tool|action|name, args…}
     * al shape del loop. Antes vivía inline en la fase 1; los nuevos scanners
     * de gramática nativa (toolGrammar.ts) pasan por la misma normalización.
     */
    const mapToolObj = (obj: Record<string, unknown> | null): HostToolCall | null => {
        if (!obj || typeof obj !== 'object') return null;
        const action = String(obj.tool || obj.action || obj.name || '').trim();
        if (!action) return null;
        let rawArgs: unknown = obj.args || obj.arguments;
        if (typeof rawArgs === 'string' && /^\s*\{/.test(rawArgs)) {
            try {
                rawArgs = JSON.parse(rawArgs);
            } catch {
                /* queda como string */
            }
        }
        const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : obj;
        const merged = { ...(obj as Record<string, unknown>), ...(args as Record<string, unknown>) };
        return hostCallFromArgs(action, merged);
    };

    // 1. Standard [TOOL_CALL] ... [/END_TOOL]
    const regex1 = /\[TOOL_CALL\]\s*([\s\S]*?)\s*\[\/END_TOOL\]/g;
    let m: RegExpExecArray | null;
    while ((m = regex1.exec(text)) !== null) {
        try {
            const call = mapToolObj(JSON.parse(m[1].trim()));
            if (call) calls.push(call);
        } catch {
            /* ignore malformed */
        }
    }

    // 1.5 Wave 110: gramáticas nativas de texto (DeepSeek DSML / GLM XML con
    // pares arg_key/arg_value). Antes de JSON suelto: si el modelo usó su
    // gramática nativa, es la verdad — el JSON suelto puede ser contenido.
    if (calls.length === 0) {
        calls.push(...extractNativeGrammarCalls(text));
    }

    // 1.6 Wave 110: JSON envuelto en el tag GLM (formato que enseña
    // promptBuilder pero que antes sólo parseaba el webview, no el loop).
    if (calls.length === 0) {
        for (const obj of extractJsonTagCalls(text)) {
            const call = mapToolObj(obj);
            if (call) calls.push(call);
        }
    }

    // 2. Balanced-brace JSON tool calls {"tool":"read_file","args":{"path":"..."}}
    if (calls.length === 0) {
        let idx = text.indexOf('{');
        while (idx !== -1) {
            let depth = 0;
            let endIdx = -1;
            for (let i = idx; i < text.length; i++) {
                if (text[i] === '{') depth++;
                else if (text[i] === '}') {
                    depth--;
                    if (depth === 0) {
                        endIdx = i;
                        break;
                    }
                }
            }
            if (endIdx !== -1) {
                try {
                    const obj = JSON.parse(text.substring(idx, endIdx + 1));
                    if (obj && typeof obj === 'object' && (obj.tool || obj.action || obj.name)) {
                        let rawArgs = obj.args || obj.arguments;
                        if (typeof rawArgs === 'string' && /^\s*\{/.test(rawArgs)) {
                            try {
                                rawArgs = JSON.parse(rawArgs);
                            } catch {
                                /* queda como string */
                            }
                        }
                        const args =
                            rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : obj;
                        const call: HostToolCall = {
                            action: obj.tool || obj.action || obj.name,
                            path: args.path || obj.path,
                            query: args.query || obj.query,
                            pattern: args.pattern || obj.pattern,
                            command: args.command || obj.command,
                            url: args.url || obj.url,
                            args: Array.isArray(args.args) ? args.args : undefined,
                            content: args.content || obj.content,
                            prompt: args.prompt || obj.prompt,
                            startLine: optionalLine(
                                args.start_line ?? args.startLine ?? obj.start_line ?? obj.startLine
                            ),
                            endLine: optionalLine(
                                args.end_line ?? args.endLine ?? obj.end_line ?? obj.endLine
                            )
                        };
                        if (
                            call.path ||
                            call.query ||
                            call.pattern ||
                            call.command ||
                            call.action === 'check'
                        ) {
                            calls.push(call);
                            break;
                        }
                    }
                } catch {
                    /* ignore */
                }
            }
            idx = text.indexOf('{', idx + 1);
        }
    }

    // De-duplicate
    const seen = new Set<string>();
    return calls.filter((c) => {
        const key = `${c.action}|${c.path || c.query || c.pattern || ''}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

/**
 * Herramientas read-only ejecutables por el bucle agéntico host-side.
 * `opencode_delegate` entra acá porque la sesión se crea con permisos de
 * solo lectura (wave 056): no escribe ni ejecuta shell en el workspace.
 */
export const READ_ONLY_ACTIONS = [
    'read_file',
    'list_dir',
    'search',
    'glob',
    'web_search',
    'web_fetch',
    'get_diagnostics',
    'opencode_delegate'
] as const;

export function isReadOnlyAction(action: string | undefined): boolean {
    return READ_ONLY_ACTIONS.includes((action || '').toLowerCase() as (typeof READ_ONLY_ACTIONS)[number]);
}
