/**
 * Giskard Assistant VSCode Extension — Core: Bucle agéntico puro (host-side)
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 025: el model → read-only tools → model con presupuesto de tokens ya
 * no vive sellado al webview del chat (adapters/agentLoop.ts). El núcleo es
 * puro de `vscode`: pide la respuesta del modelo (streamChat), ejecuta las
 * tools (execTool) y reporta su relato por sinks — el chat y el Agent
 * Manager son adaptadores que deciden dónde pintar cada evento.
 */

import { trimHistory, type ChatMessage } from './contextWindow';
import { extractToolCalls, isReadOnlyAction, type HostToolCall } from './toolCalls';
import { hostCallFromArgs } from './toolGrammar';

export interface AgentLoopToolResult {
    ok: boolean;
    output: string;
}

/** Eventos del bucle: el adapter los convierte en tokens de webview o líneas de OutputChannel. */
export interface AgentLoopSink {
    /** Inicio del paso `step` (1-based ya incrementado). */
    onStepStart?(step: number): void;
    /** El modelo no devolvió contenido en el paso dado. */
    onEmptyReply?(step: number): void;
    /** Herramientas de escritura/exec pedidas — el loop corta. */
    onBlockingTools?(actions: string[]): void;
    /** Start de una tool read-only (antes de ejecutar). */
    onToolStart?(call: HostToolCall): void;
    /** Resultado de tool read-only ya ejecutada. */
    onToolResult?(call: HostToolCall, result: AgentLoopToolResult): void;
    /** Fin de la tanda de tools (el modelo vuelve a razonar). */
    onRethinking?(): void;
    /** Presupuesto de pasos agotado sin respuesta libre. */
    onBudgetExhausted?(steps: number): void;
}

export interface AgentLoopCoreContext {
    /** Respuesta COMPLETA (content) del modelo para el turno de mensajes dado. */
    streamChat(messages: ChatMessage[]): Promise<string>;
    /** Ejecuta una tool; debe ser de lectura (el núcleo rechaza el resto). */
    execTool(call: HostToolCall): Promise<AgentLoopToolResult>;
    sink: AgentLoopSink;
}

export interface AgentLoopCoreOptions {
    /** Transcript inicial YA armado por el adapter (system + historial + user). */
    initialMessages: ChatMessage[];
    /** Máximo de pasos del bucle (fusible anti-bucle). */
    maxSteps: number;
    /** Presupuesto de tokens del transcript; cada turno se recorta a esto. */
    budgetTokens: number;
    /** Abort cooperativo: se chequea entre pasos y dentro del stream. */
    signal?: AbortSignal;
}

export type AgentLoopCoreReason = 'done' | 'budget' | 'blocking-tool' | 'empty-reply' | 'aborted';

export interface AgentLoopCoreResult {
    finalReply: string;
    /** El modelo cerró con una respuesta libre de tool calls en algún paso. */
    produced: boolean;
    stepsExecuted: number;
    /** Transcript final (con system y recortado al presupuesto). */
    messages: ChatMessage[];
    toolRuns: Array<{ call: HostToolCall; ok: boolean }>;
    reason: AgentLoopCoreReason;
}

/** Etiqueta legible de una tool call para los relatos. */
export function toolTargetOf(call: HostToolCall): string {
    return (call.path || call.query || call.pattern || '').toString();
}

/**
 * Bucle agéntico puro: modelo → tools read-only → modelo, con presupuesto y
 * fusible de pasos. No toca vista alguna — el adapter decide el render.
 */
/**
 * Wave 132: parse del protocolo JSON forzado (ollama loop). Acepta
 * {"thought","tool","args"} y variantes ({reply}, {calls:[…]}). Devuelve
 * null si la respuesta no es ese protocolo (el caller cae al escaneo de
 * texto con extractToolCalls).
 */
export function parseStructuredReply(reply: string): { visibleReply: string; calls: HostToolCall[] } | null {
    const text = (reply || '').trim();
    if (!text.startsWith('{')) return null;
    try {
        const j = JSON.parse(text) as Record<string, unknown>;
        if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
        if (!('tool' in j) && !('calls' in j) && !('reply' in j) && !('thought' in j)) return null;
        const visibleReply = String(j.reply ?? j.thought ?? '');
        if (typeof j.tool === 'string' && j.tool.trim()) {
            const args = (j.args || {}) as Record<string, unknown>;
            const call = hostCallFromArgs(String(j.tool), args);
            return { visibleReply, calls: call ? [call] : [] };
        }
        if (Array.isArray(j.calls)) {
            const calls = (j.calls as Array<Record<string, unknown>>)
                .map((c) =>
                    hostCallFromArgs(
                        String(c.tool || c.action || ''),
                        (c.args || {}) as Record<string, unknown>
                    )
                )
                .filter(Boolean) as HostToolCall[];
            return { visibleReply, calls };
        }
        return { visibleReply, calls: [] };
    } catch {
        return null;
    }
}

export async function runAgentLoopCore(
    ctx: AgentLoopCoreContext,
    opts: AgentLoopCoreOptions
): Promise<AgentLoopCoreResult> {
    const toolRuns: AgentLoopCoreResult['toolRuns'] = [];
    let messages: ChatMessage[] = trimHistory([...opts.initialMessages], opts.budgetTokens);
    let finalReply = '';
    let produced = false;
    let stepsRan = 0;
    let reason: AgentLoopCoreReason = 'budget';

    for (let step = 0; step < opts.maxSteps && !opts.signal?.aborted; step++) {
        if (step > 0) ctx.sink.onStepStart?.(step + 1);

        const reply = await ctx.streamChat(messages);
        stepsRan = step + 1;
        if (opts.signal?.aborted) {
            return {
                finalReply: '',
                produced: false,
                stepsExecuted: stepsRan,
                messages,
                toolRuns,
                reason: 'aborted'
            };
        }

        if (!reply.trim()) {
            ctx.sink.onEmptyReply?.(step + 1);
            return {
                finalReply: '',
                produced: false,
                stepsExecuted: stepsRan,
                messages,
                toolRuns,
                reason: 'empty-reply'
            };
        }
        // Wave 132: protocolo JSON forzado (ollama loop) — la respuesta puede
        // venir como {"thought","tool","args"} puro. Parse estructurado primero,
        // fallback al escaneo de texto.
        const structured = parseStructuredReply(reply);
        const visibleReply = structured ? structured.visibleReply : reply;
        // Paridad chat: el transcript se recorta tras CADA turno.
        messages = trimHistory(
            [...messages, { role: 'assistant', content: visibleReply }],
            opts.budgetTokens
        );

        const calls = structured ? structured.calls : extractToolCalls(reply);
        if (calls.length === 0) {
            finalReply = structured ? structured.visibleReply : reply;
            produced = true;
            reason = 'done';
            break;
        }

        const readOnly = calls.filter((c) => isReadOnlyAction(c.action));
        const blocking = calls.filter((c) => !isReadOnlyAction(c.action));

        // Las tools de escritura/exec cortan el bucle: el usuario aplica
        // después desde la UI del chat (el Agent Manager ni siquiera las
        // ofrece, pero un modelo insistente no debe colgar el run).
        if (blocking.length > 0) {
            ctx.sink.onBlockingTools?.(blocking.map((b) => b.action));
            finalReply = reply;
            produced = true;
            reason = 'blocking-tool';
            break;
        }

        for (const call of readOnly) {
            ctx.sink.onToolStart?.(call);
            const res = await ctx.execTool(call);
            toolRuns.push({ call, ok: res.ok });
            messages = trimHistory([...messages, { role: 'tool', content: res.output }], opts.budgetTokens);
            ctx.sink.onToolResult?.(call, res);
        }
        ctx.sink.onRethinking?.();
    }

    const aborted = Boolean(opts.signal?.aborted);
    if (aborted && !produced) {
        return {
            finalReply: '',
            produced: false,
            stepsExecuted: stepsRan,
            messages,
            toolRuns,
            reason: 'aborted'
        };
    }

    // Wave 013 (paridad): presupuesto agotado sin respuesta libre — el último
    // mensaje assistant real (no el resultado crudo de una tool) es el
    // fallback del turno.
    if (!finalReply) {
        const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant');
        finalReply = lastAssistant ? lastAssistant.content : '';
    }
    if (!produced) {
        ctx.sink.onBudgetExhausted?.(opts.maxSteps);
        reason = 'budget';
    }

    return {
        finalReply,
        produced,
        stepsExecuted: Math.min(stepsRan, opts.maxSteps),
        messages,
        toolRuns,
        reason
    };
}
