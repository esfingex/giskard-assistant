/**
 * Giskard Assistant VSCode Extension — Presupuesto de tools por tokens
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 023: el límite real del bucle de tools es la ventana de contexto, no
 * un número fijo de rondas ni topes de caracteres. Estos helpers calculan
 * cuántos tokens puede consumir el contexto acumulado de tools en una ronda.
 */

import {
    getModelMaxContextWindow,
    outputTokenBudget,
    promptTokenBudget
} from './contextWindow';

/** Fusible anti-bucle: muchas rondas son legítimas, pero un modelo enloquecido no debe correr sin fin. */
export const DEFAULT_MAX_TOOL_ROUNDS = 24;
export const MAX_TOOL_ROUNDS_LIMIT = 50;

/** Presupuesto inicial seguro hasta que el host conozca el modelo de la pestaña. */
export const DEFAULT_TOOL_CONTEXT_TOKENS = 16000;

/** Reparto del presupuesto de prompt entre historial y contexto de tools. */
export const TOOL_CONTEXT_SHARE_REMOTE = 0.35;
export const TOOL_CONTEXT_SHARE_STATELESS = 0.75;

function finiteInt(value: unknown): number | null {
    const n = Math.floor(Number(value));
    return Number.isFinite(n) ? n : null;
}

/** Acota las rondas al rango soportado; valores inválidos caen al default. */
export function clampToolRounds(value: unknown): number {
    const n = finiteInt(value);
    if (n === null || n <= 0) return DEFAULT_MAX_TOOL_ROUNDS;
    return Math.min(MAX_TOOL_ROUNDS_LIMIT, Math.max(1, n));
}

/**
 * Tokens disponibles para el contexto acumulado de tools.
 *
 * `share` deja el resto del prompt para el encabezado del sistema y el
 * historial (en remoto el historial ya se recorta al 55%). Si el operador fijó
 * `maxToolContextTokens` (> 0), ese valor manda, acotado al 90% del prompt
 * para no dejar sin espacio a la pregunta ni a la salida.
 */
export function resolveToolContextTokens(
    model: string,
    numPredict: number | undefined,
    share: number,
    requested?: number
): number {
    const maxCtx = getModelMaxContextWindow(model);
    const outputTokens = outputTokenBudget(maxCtx, numPredict);
    const promptTokens = promptTokenBudget(maxCtx, outputTokens);
    const auto = Math.max(768, Math.floor(promptTokens * share));
    const wanted = finiteInt(requested);
    if (wanted !== null && wanted > 0) {
        return Math.max(512, Math.min(wanted, Math.floor(promptTokens * 0.9)));
    }
    return auto;
}

/** Reparto según el backend: remoto conserva historial; giskard-sys manda un prompt único. */
export function toolContextShare(hasServerHistory: boolean): number {
    return hasServerHistory ? TOOL_CONTEXT_SHARE_REMOTE : TOOL_CONTEXT_SHARE_STATELESS;
}
