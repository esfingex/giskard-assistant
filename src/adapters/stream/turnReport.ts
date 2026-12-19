/**
 * Giskard Assistant VSCode Extension — Stream: relato de cierre de turno
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 134: la auditoría del turno (wave 100) y el guard de flujo vacío
 * (wave 013) vivían inline en stream/remote.ts, que quedó al borde del gate
 * de 500 líneas. Viven acá y la línea de auditoría cuenta lo que antes era
 * invisible: cuánto razonó el modelo, cuántas tools llegaron por el canal
 * nativo y si la respuesta es un tool call ininteligible.
 */

import type * as vscode from 'vscode';
import { appendAppLog } from '../../core/appLog';
import { looksLikeMalformedToolCall } from '../../core/toolCalls';
import { clearAgentActivity } from '../statusBar';

export interface StreamEndFacts {
    model: string;
    /** Respuesta visible (sin razonamiento). */
    answer: string;
    /** Razonamiento separado por el thinking emitter: no va al historial. */
    thinking?: string;
    finish?: string;
    /** Tool calls que llegaron por el canal nativo `delta.tool_calls`. */
    nativeToolCalls?: number;
}

/** Audita el turno en el canal "Giskard Assistant": qué dijo el modelo y por dónde vinieron las tools. */
export function logStreamEnd(facts: StreamEndFacts): void {
    const replyPreview = facts.answer.replace(/\s+/g, ' ').slice(0, 240);
    const hasTool = /\[TOOL_CALL\]|<tool_call>|"tool"\s*:|"action"\s*:|"name"\s*:/.test(facts.answer);
    const malformed = looksLikeMalformedToolCall(facts.answer);
    appendAppLog(
        `stream end (${facts.model}): chars=${facts.answer.length} finish=${facts.finish || 'stop'} ` +
            `tools=${hasTool ? 'yes' : 'no'} think=${(facts.thinking || '').length} ` +
            `native=${facts.nativeToolCalls || 0}${malformed ? ' malformed=yes' : ''} reply="${replyPreview}"`
    );
}

/** Wave 013: stream sin contenido ni HTTP error — el chat avisaba con una burbuja en blanco. */
export function reportEmptyStream(
    view: vscode.WebviewView,
    model: string,
    tabId?: string,
    thinkingChars = 0
): void {
    clearAgentActivity();
    const reasoningNote =
        thinkingChars > 0
            ? ` El modelo razonó ${thinkingChars} caracteres sin dar una respuesta visible.`
            : '';
    view.webview.postMessage({
        type: 'streamError',
        model,
        tabId,
        error:
            `⚠️ ${model} respondió con un flujo vacío (0 tokens).${reasoningNote}\n\n` +
            `💡 Puede ser una caída temporal del proveedor o contexto agotado por el tamaño del prompt. Reintenta; si persiste revisa la API Key y la conectividad en Settings ⚙️.`
    });
}

/** Wave 014: el proveedor nunca mandó el primer token dentro del presupuesto de TTFB. */
export function reportFirstTokenTimeout(
    view: vscode.WebviewView,
    model: string,
    tabId?: string,
    timeoutMs = 0
): void {
    clearAgentActivity();
    view.webview.postMessage({
        type: 'streamError',
        model,
        tabId,
        error:
            `⚠️ Timeout esperando el primer token (${Math.round(timeoutMs / 1000)}s) de '${model}'.\n\n` +
            `💡 La cola de modelos grandes (550B+) en free tier puede tardar más de la cuenta — reintenta, o usa un modelo más pequeño. Si persiste, verifica tu API Key en Settings ⚙️.`
    });
}

/** Wave 053: el proveedor dejó de enviar datos después del primer token. */
export function reportIdleTimeout(
    view: vscode.WebviewView,
    model: string,
    tabId?: string,
    idleTimeoutMs = 0
): void {
    clearAgentActivity();
    view.webview.postMessage({
        type: 'streamError',
        model,
        tabId,
        error:
            `⚠️ '${model}' dejó de enviar datos durante ${Math.max(1, Math.round(idleTimeoutMs / 1000))}s.\n\n` +
            `💡 La respuesta parcial quedó en el chat. Reintenta o elige otro modelo; si se repite, revisa la conectividad del proveedor.`
    });
}
