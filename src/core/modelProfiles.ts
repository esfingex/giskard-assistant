/**
 * Giskard Assistant VSCode Extension — Core: perfiles de modelo
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 131: los reasoners (thinking) consumen el presupuesto de SALIDA en
 * pensar antes de emitir la tool call — con presupuestos de obrero quedan
 * mudos o truncados (documentado: nemotron-550b). El harness escala sus
 * presupuestos automáticamente cuando detecta un reasoner.
 */

import { getModelCapabilities } from './modelCapabilities';

/** ¿El modelo es un reasoner (thinking) por capacidades o por nombre? */
export function isReasonerModel(model: string): boolean {
    if (getModelCapabilities(model || '').thinking) return true;
    return /550b|ultra/i.test(model || '');
}

/**
 * Presupuesto de salida para el modelo: los reasoners necesitan pensar
 * antes de responder — x4 con tope (el ctx de 128k no soporta más).
 */
export function outputBudgetFor(model: string, base: number | undefined): number | undefined {
    if (!isReasonerModel(model)) return base;
    return Math.min(Math.max(base || 8192, 24576), 32768);
}

/** Rondas de tool del loop: los reasoners necesitan el doble (piensan entre rondas). */
export function stepsFor(model: string, baseSteps: number): number {
    return isReasonerModel(model) ? Math.min(baseSteps * 2, 24) : baseSteps;
}
