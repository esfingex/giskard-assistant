/**
 * Giskard Assistant VSCode Extension — Wave 020: plan del preset :free
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Separa la decisión (qué habilitar del multi-pick, sin tocar el modelo
 * activo ni los bloqueados) del cableado de VS Code. Sin estado, sin `this`.
 */

export interface FreePresetState {
    /** ids ya habilitados para el chat */
    enabled: string[];
    /** ids bloqueados por 404 (blocklist persistente de wave 019) */
    blocked: string[];
}

export interface FreePresetPlan {
    /** elegidos a habilitar (nuevos y no bloqueados) */
    toEnable: string[];
    /** elegidos que ya estaban habilitados (no-op, se reportan) */
    alreadyEnabled: string[];
    /** elegidos bloqueados — jamás se habilitan en silencio */
    blockedExcluded: string[];
}

/**
 * Clasifica la selección del operador en nuevas habilitaciones, no-ops y
 * bloqueados (excluidos con aviso, nunca re-habilitados sin reactivación
 * explícita de la wave 019).
 */
export function planFreePreset(picked: string[], state: FreePresetState): FreePresetPlan {
    const enabled = new Set(state.enabled);
    const blocked = new Set(state.blocked);
    const toEnable: string[] = [];
    const alreadyEnabled: string[] = [];
    const blockedExcluded: string[] = [];
    for (const id of picked) {
        if (blocked.has(id)) {
            blockedExcluded.push(id);
        } else if (enabled.has(id)) {
            alreadyEnabled.push(id);
        } else {
            toEnable.push(id);
        }
    }
    return { toEnable, alreadyEnabled, blockedExcluded };
}
