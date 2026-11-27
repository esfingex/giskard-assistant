/**
 * Giskard Assistant VSCode Extension — Core: compactación mecánica de historial
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 116 (port del esencia de OpenCode session/compaction.ts, versión
 * determinista): los turnos viejos NO se tiran enteros (trimHistory) — se
 * DIGIEREN: usuario → primeros ~250 chars, asistente → primeros ~350 chars
 * + marcador. El hilo de la conversación sobrevive sin llamada al modelo
 * (el resumen-LLM es el paso 2, cuando haya camino silencioso al proveedor).
 *
 * Igual que trimHistory: system y el PRIMER user (tarea original) nunca se
 * tocan; el tail reciente queda verbatim.
 */

import { estimateTokens, trimHistory, type ChatMessage } from './contextWindow';

const DIGEST_USER_CHARS = 250;
const DIGEST_ASSISTANT_CHARS = 350;
const DIGEST_MARKER = '…[recortado por compactación — el detalle completo quedó fuera del contexto]';

/** Proporción del presupuesto que queda verbatim desde el final. */
const KEEP_RATIO = 0.45;

function digestMessage(m: ChatMessage): ChatMessage {
    const cap = m.role === 'user' ? DIGEST_USER_CHARS : DIGEST_ASSISTANT_CHARS;
    const body = m.content.trim();
    if (body.length <= cap) return m; // corto: se conserva tal cual
    return { ...m, content: body.slice(0, cap).trim() + '\n' + DIGEST_MARKER };
}

/**
 * Compacta el historial cuando no entra en `budget`: mantiene verbatim el
 * tail reciente (KEEP_RATIO del budget) y digiere el resto. Si aún así no
 * cabe, delega en trimHistory (descarte de pares viejos, comportamiento
 * previo). Idempotente y sin efectos: devuelve NUEVO array.
 */
export function digestHistory(history: ChatMessage[], budget: number): ChatMessage[] {
    if (!history || history.length === 0) return history;

    let total = 0;
    for (const m of history) total += estimateTokens(m.content);
    if (total <= budget) return history;

    const keepBudget = Math.floor(budget * KEEP_RATIO);

    // tail verbatim: desde el final hasta agotar keepBudget
    const tailStart = (() => {
        let acc = 0;
        let i = history.length;
        while (i > 0) {
            const cost = estimateTokens(history[i - 1].content);
            if (acc + cost > keepBudget) break;
            acc += cost;
            i--;
        }
        return i;
    })();

    const head = history.slice(0, tailStart);
    const tail = history.slice(tailStart);

    // system (índice 0) y el PRIMER user nunca se digieren
    const firstUserIdx = head.findIndex((m) => m.role === 'user');
    const headDigested = head.map((m, idx) => {
        if (idx === 0 && m.role === 'system') return m;
        if (idx === firstUserIdx) return m;
        return digestMessage(m);
    });

    const result = [...headDigested, ...tail];
    let resultTokens = 0;
    for (const m of result) resultTokens += estimateTokens(m.content);

    if (resultTokens <= budget) return result;
    return trimHistory(result, budget); // fallback: descarte como antes
}
