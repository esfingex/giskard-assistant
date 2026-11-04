/**
 * Giskard Assistant VSCode Extension — Core: Presupuesto del bucle agéntico
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 029: la fórmula numCtx/predict/margin/loopBudget vivía duplicada en
 * agentLoop.ts y agentManager.ts (y el residuo AI en cuarentena intentó
 * unificarla con un configService fantasma). Aca vive UNA vez, pura, con
 * los defaults inyectados por cada adapter. Sin vscode.
 *
 * Límites separados por diseño: las RONDAS son el fusible de toolBudget.ts
 * (clampToolRounds/maxToolRounds, wave 023); esto es solo el presupuesto de
 * tokens de una ventana.
 */

import { getModelMaxContextWindow } from './contextWindow';

/** Cap del num_ctx para el bucle host-side (heredado de la formula del chat). */
export const LOOP_NUM_CTX_CAP = 32768;

export interface AgentLoopOverrides {
    numCtx?: number;
    numPredict?: number;
}

export interface LoopBudget {
    numCtx: number;
    predictBudget: number;
    margin: number;
    inputBudget: number;
}

/**
 * Presupuesto del bucle agéntico: prompt debe caber en num_ctx -
 * num_predict - margen. `overrides?.numCtx || modelMax` (semántica `||`
 * del refactor: un 0 explícito cae al default del modelo).
 */
export function calculateLoopBudget(
    model: string,
    overrides: AgentLoopOverrides,
    defaultNumPredict: number
): LoopBudget {
    const numCtx = Math.min(overrides?.numCtx || getModelMaxContextWindow(model), LOOP_NUM_CTX_CAP);
    const predictBudget = Math.min(
        overrides?.numPredict || defaultNumPredict,
        Math.max(512, numCtx - 2048)
    );
    const margin = Math.min(2000, Math.max(256, Math.floor(numCtx * 0.05)));
    return {
        numCtx,
        predictBudget,
        margin,
        inputBudget: Math.max(1024, numCtx - predictBudget - margin)
    };
}
