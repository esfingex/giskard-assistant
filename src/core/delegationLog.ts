/**
 * Giskard Assistant VSCode Extension — Core: registro de delegaciones
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 117: log en memoria de las delegaciones a OpenCode (subagentes):
 * qué se pidió, con qué modelo, sesión, estado y tamaño del resultado.
 * Máximo 30 entradas (las viejas se descartan). Sin persistencia: la UI
 * de sub-pestañas es el paso siguiente; acá está la fuente de verdad.
 */

export interface DelegationEntry {
    id: string;
    prompt: string;
    model?: string;
    sessionID?: string;
    status: 'running' | 'ok' | 'error';
    startedAt: number;
    endedAt?: number;
    chars?: number;
}

const MAX_ENTRIES = 30;
const log: DelegationEntry[] = [];

let seq = 0;

export function startDelegation(prompt: string, model?: string): string {
    const id = 'del_' + Date.now().toString(36) + '_' + ++seq;
    log.unshift({ id, prompt: prompt.slice(0, 300), model, status: 'running', startedAt: Date.now() });
    if (log.length > MAX_ENTRIES) log.length = MAX_ENTRIES;
    return id;
}

export function endDelegation(
    id: string,
    status: 'ok' | 'error',
    sessionID?: string,
    chars?: number
): void {
    const entry = log.find((e) => e.id === id);
    if (!entry) return;
    entry.status = status;
    entry.endedAt = Date.now();
    if (sessionID) entry.sessionID = sessionID;
    if (chars !== undefined) entry.chars = chars;
}

export function getDelegationLog(): readonly DelegationEntry[] {
    return log;
}
