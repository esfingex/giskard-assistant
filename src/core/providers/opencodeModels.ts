/**
 * Giskard Assistant VSCode Extension — Core: Catálogo OpenCode Models / Go
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 055: OpenCode expone su catálogo en
 *   https://opencode.ai/inference/v1/models        (OpenCode Models)
 *   https://opencode.ai/inference/go/v1/models     (Go)
 * con `limit.context`, `limit.output`, `api` y `cost` por modelo.
 *
 * Este módulo es puro (sin vscode, sin fetch): normaliza la respuesta y
 * registra la ventana real. El adapter `opencodeProvider` hace la request.
 *
 * Restricción oficial: los modelos free-tier solo se pueden usar DENTRO de
 * OpenCode; otros clientes reciben 403. Para OpenCode Models (pago) se
 * excluyen los gratis; para Go se incluyen porque la suscripción es la que
 * habilita el uso externo.
 */

import { setModelContextWindow } from '../contextWindow';

export interface OpenCodeModelInfo {
    id: string;
    /** Ventana de contexto real declarada por OpenCode (tokens). */
    context?: number;
    /** Tope de salida declarado por OpenCode (tokens). */
    output?: number;
    /** coste 0/0 = free-tier (solo dentro de OpenCode). */
    free: boolean;
}

/** Deriva el endpoint de modelos desde la base URL de chat. */
export function modelsUrlFor(baseUrl: string): string {
    const clean = String(baseUrl || '').replace(/\/+$/, '');
    const marker = '/inference/';
    const idx = clean.indexOf(marker);
    if (idx >= 0) {
        const prefix = clean.slice(0, idx + marker.length);
        const go = clean.slice(idx + marker.length).startsWith('go/');
        return `${prefix}${go ? 'go/' : ''}v1/models`;
    }
    return 'https://opencode.ai/inference/v1/models';
}

/**
 * Filtra a modelos de chat que hablan OpenAI Chat Completions (el único
 * protocolo que este cliente sabe rutear hoy). Claude (messages), GPT
 * (responses), Gemini (generate-content) y decisiones quedan fuera.
 */
export function normalizeOpenCodeModels(payload: unknown): OpenCodeModelInfo[] {
    const data = (payload as { data?: unknown })?.data;
    if (!Array.isArray(data)) return [];
    const out: OpenCodeModelInfo[] = [];
    for (const raw of data) {
        if (!raw || typeof raw !== 'object') continue;
        const model = raw as Record<string, unknown>;
        if (typeof model.id !== 'string' || model.type !== 'chat') continue;
        const api = (model.api ?? null) as
            { 'chat-completions'?: { text?: unknown; context?: unknown; output?: unknown } } | undefined;
        if (!api || typeof api !== 'object' || !api['chat-completions']) continue;

        const cost = (model.cost ?? null) as
            { text?: { input?: { price?: unknown }; output?: { price?: unknown } } } | undefined;
        const limit = (model.limit ?? null) as { context?: unknown; output?: unknown } | undefined;

        const inputPrice = Number(cost?.text?.input?.price ?? 0);
        const outputPrice = Number(cost?.text?.output?.price ?? 0);
        const context = Number(limit?.context);
        const output = Number(limit?.output);

        out.push({
            id: model.id,
            context: Number.isFinite(context) && context > 0 ? context : undefined,
            output: Number.isFinite(output) && output > 0 ? output : undefined,
            free: inputPrice <= 0 && outputPrice <= 0
        });
    }
    return out;
}

/**
 * Devuelve los IDs usables y registra la ventana de TODOS los modelos del
 * catálogo (incluidos los free, para cuando se usen vía OpenCode local).
 */
export function parseOpenCodeModels(payload: unknown, options: { includeFree?: boolean } = {}): string[] {
    const infos = normalizeOpenCodeModels(payload);
    for (const info of infos) {
        if (info.context) setModelContextWindow(info.id, info.context);
    }
    return infos
        .filter((info) => options.includeFree || !info.free)
        .map((info) => info.id)
        .sort();
}
