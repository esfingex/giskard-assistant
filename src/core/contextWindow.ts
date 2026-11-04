/**
 * Giskard Assistant VSCode Extension — Adapter: Context Window Management
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Fase 2: token estimation + sliding-window trimming so every request fits inside
 * the model's context window and generations never die from an overflowing context.
 */

export interface ChatMessage {
    role: 'system' | 'user' | 'assistant' | 'tool';
    content: string;
}

/**
 * Rough token estimate without a tokenizer.
 * Code/English ≈ 1 token / 4 chars; Spanish (more dense) ≈ 1 token / 3 chars.
 * Only used for budget trimming, so precision is not critical.
 */
export function estimateTokens(text: string): number {
    if (!text) return 0;
    // Count characters but give ~25% extra weight to accented/non-ASCII (Spanish is denser)
    let nonAscii = 0;
    for (let i = 0; i < text.length; i++) {
        if (text.charCodeAt(i) > 127) nonAscii++;
    }
    const effective = text.length + nonAscii * 0.5;
    return Math.max(1, Math.ceil(effective / 3.2));
}

/** Coste estimado de una lista de mensajes (para presupuestos conjuntos). */
export function messagesTokenCost(messages: ChatMessage[]): number {
    let total = 0;
    for (const message of messages) total += estimateTokens(message.content);
    return total;
}

/**
 * Recorta texto a un máximo de tokens aproximados desde el inicio o el final.
 * Se usa para conservar la cabecera del sistema y la pregunta del usuario a la
 * vez que se elimina el contexto intermedio que ya no cabe.
 */
export function sliceTextByTokens(
    text: string,
    maxTokens: number,
    from: 'start' | 'end' = 'start'
): string {
    if (!text || maxTokens <= 0) return '';
    if (estimateTokens(text) <= maxTokens) return text;

    let low = 0;
    let high = text.length;
    while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        const candidate = from === 'start' ? text.slice(0, mid) : text.slice(text.length - mid);
        if (estimateTokens(candidate) <= maxTokens) {
            low = mid;
        } else {
            high = mid - 1;
        }
    }
    return from === 'start' ? text.slice(0, low) : text.slice(text.length - low);
}

/**
 * Ajusta el prompt completo a la ventana del modelo SIN cortar la pregunta del
 * usuario. Conserva el inicio (reglas/sistema) y el final (la petición actual) y
 * elimina el bloque intermedio. Si la pregunta por sí sola excede el presupuesto,
 * se conserva su comienzo y se descarta la cabecera antes que la pregunta.
 */
export function fitPromptPreservingQuestion(
    fullPrompt: string,
    userPrompt: string | undefined,
    budgetTokens: number
): string {
    if (!fullPrompt) return '';
    const budget = Math.max(64, Math.floor(budgetTokens));
    if (estimateTokens(fullPrompt) <= budget) return fullPrompt;

    const marker = '\n\n… [contexto intermedio recortado para ajustar la ventana del modelo] …\n\n';
    const available = Math.max(32, budget - estimateTokens(marker));
    const question = (userPrompt || '').trim();
    const questionIndex = question.length >= 8 ? fullPrompt.lastIndexOf(question) : -1;

    if (questionIndex >= 0) {
        const head = fullPrompt.slice(0, questionIndex);
        const tail = fullPrompt.slice(questionIndex);
        // Reserva una cabecera pequeña; el resto va a la pregunta actual.
        const headReserve = Math.min(1200, Math.floor(available * 0.3));
        const tailBudget = Math.min(estimateTokens(tail), Math.max(64, available - headReserve));
        const headBudget = Math.max(0, available - tailBudget);
        return (
            sliceTextByTokens(head, headBudget, 'start') +
            marker +
            sliceTextByTokens(tail, tailBudget, 'start')
        );
    }

    // Sin coincidencia exacta: conserva el inicio y el final, corta el centro.
    const headBudget = Math.floor(available * 0.35);
    const tailBudget = available - headBudget;
    return (
        sliceTextByTokens(fullPrompt, headBudget, 'start') +
        marker +
        sliceTextByTokens(fullPrompt, tailBudget, 'end')
    );
}

/**
 * Sliding window: trim the OLDEST whole turns (user+assistant pairs) until the
 * history fits inside `budget` tokens. The system message and the FIRST user
 * message (original task) are ALWAYS kept — the model never forgets what it was
 * asked to do. Never cuts a turn in half.
 */
export function trimHistory(history: ChatMessage[], budget: number): ChatMessage[] {
    if (!history || history.length === 0) return history;
    let total = 0;
    for (const m of history) total += estimateTokens(m.content);
    if (total <= budget) return history;

    const kept: ChatMessage[] = [];
    // System message (index 0) and first user message (index 1) are never trimmed
    let start = 0;
    if (history[0] && history[0].role === 'system') {
        kept.push(history[0]);
        start = 1;
    }
    // First user message is the original task — always preserve
    const firstUser = history.slice(start).find((m) => m.role === 'user');
    if (firstUser && kept.findIndex((k) => k === firstUser) === -1) {
        kept.push(firstUser);
    }

    // Build from newest backwards, keeping what fits
    const newestFirst = history
        .slice(start)
        .filter((m) => m !== firstUser)
        .reverse();
    const candidate: ChatMessage[] = [];
    let used = kept.reduce((sum, m) => sum + estimateTokens(m.content), 0);
    for (const msg of newestFirst) {
        const cost = estimateTokens(msg.content);
        if (used + cost > budget) break;
        candidate.unshift(msg);
        used += cost;
    }
    return [...kept, ...candidate];
}

/**
 * Build the message list for /api/chat from a per-tab history plus the new user turn.
 * Assures the result fits `budget` tokens.
 */
export function buildChatMessages(
    history: ChatMessage[],
    system: string,
    userContent: string,
    budget: number
): ChatMessage[] {
    const base: ChatMessage[] = [
        { role: 'system', content: system },
        ...history.filter((m) => m.role !== 'system')
    ];
    const withUser: ChatMessage[] = [...base, { role: 'user', content: userContent }];
    return trimHistory(withUser, budget);
}

// ── Registry de ventanas de contexto por modelo (movido desde chatWebview, wave 3) ──

const _modelContextRegistry: Map<string, number> = new Map();

export function setModelContextWindow(modelName: string, maxTokens: number) {
    if (modelName && maxTokens > 0) {
        _modelContextRegistry.set(modelName.toLowerCase().trim(), maxTokens);
    }
}

export function getModelMaxContextWindow(modelName: string): number {
    const cleanName = (modelName || '').toLowerCase().trim();
    if (_modelContextRegistry.has(cleanName)) {
        return _modelContextRegistry.get(cleanName)!;
    }
    // Remote models default to unrestrictive modern baseline (128,000 tokens), local models default to 32,768 tokens
    return cleanName.startsWith('local:') ? 32768 : 128000;
}

// ── Presupuesto de tokens para streaming ─────────────────────────────────────

/** Margen de seguridad de la ventana (tokens de plantilla/SSE). */
export function contextSafetyMargin(maxCtx: number): number {
    return Math.min(2048, Math.max(256, Math.floor(maxCtx * 0.05)));
}

/** Presupuesto de salida: nunca se come media ventana en modelos pequeños. */
export function outputTokenBudget(maxCtx: number, requested?: number): number {
    const cap = Math.max(256, Math.min(8192, Math.floor(maxCtx * 0.3)));
    const wanted = requested && requested > 0 ? requested : maxCtx >= 64000 ? 8192 : 4096;
    return Math.max(256, Math.min(wanted, cap));
}

/** Tokens disponibles para historial + pregunta, tras reservar la salida. */
export function promptTokenBudget(maxCtx: number, outputTokens: number): number {
    return Math.max(512, maxCtx - outputTokens - contextSafetyMargin(maxCtx));
}

// ── Presupuesto de salida para requests de GENERACIÓN (streams) ──────────────

/** Default combinado de ModelSettings (un override igual a este NO es decisión). */
export const DEFAULT_MODEL_NUM_PREDICT = 4096;

/**
 * Presupuesto de salida para el request de streaming.
 *
 * Wave 032: stream/remote pedía max_tokens con el default COMBINADO de
 * ModelSettings (numPredict 4096) — los reportes de modelos grandes
 * (550B+) siempre morían al tope con finish_reason=length y ni siquiera
 * avisábamos. Ahora el default escala con la ventana (16k en remotos de
 * 128k+) y el override del operador SOLO manda si pidió MÁS que el default:
 * bajar el tope sigue siendo posible configurando numPredict bajo.
 */
export function streamOutputBudget(maxCtx: number, requested?: number): number {
    const cap = Math.min(16384, Math.floor(Math.max(1024, maxCtx) * 0.5));
    const byWindow = maxCtx >= 64000 ? 16384 : maxCtx >= 16384 ? 8192 : 4096;
    if (requested && requested > DEFAULT_MODEL_NUM_PREDICT) {
        return Math.max(512, Math.min(requested, cap));
    }
    return Math.max(512, Math.min(byWindow, cap));
}
