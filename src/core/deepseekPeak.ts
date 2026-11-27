/**
 * Giskard Assistant VSCode Extension — Core: ventanas PEAK de DeepSeek
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Puro (sin `vscode` ni red) para testear con node:test. El aviso de tarifas
 * peak aplica SOLO a la API oficial (`api.deepseek.com`); un `deepseek-*`
 * servido por OpenCode Go, OpenRouter o NIM no tiene tarifa por horario.
 */

export interface PeakInfo {
    isPeak: boolean;
    label: string;
    nextTransitionUtc: string;
}

/**
 * Regla del usuario (2026-09-09): trabajo pagado contra la API oficial de
 * DeepSeek SOLO en off-peak. Ventanas peak UTC (lun-vie): 01:00-04:00 y
 * 06:00-10:00. Devuelve estado actual y próxima transición UTC.
 */
export function getPeakInfo(now: Date = new Date()): PeakInfo {
    const day = now.getUTCDay();
    const h = now.getUTCHours();
    const weekday = day >= 1 && day <= 5;
    const isPeak = weekday && ((h >= 1 && h < 4) || (h >= 6 && h < 10));

    // Próxima transición: barrer fronteras (inicio/fin de ventana) hasta 8 días.
    const boundaries = [1, 4, 6, 10];
    let next: Date | null = null;
    for (let d = 0; d < 8 && !next; d++) {
        for (const b of boundaries) {
            const cand = new Date(
                Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + d, b, 0, 0)
            );
            if (cand <= now) {
                continue;
            }
            const cd = cand.getUTCDay();
            if (cd >= 1 && cd <= 5) {
                next = cand;
                break;
            }
        }
    }

    return {
        isPeak,
        label: isPeak ? 'PEAK' : 'OFF-PEAK',
        nextTransitionUtc: next ? next.toISOString().slice(0, 16).replace('T', ' ') : 'n/a'
    };
}

/**
 * El aviso de PEAK es SOLO para la API oficial de DeepSeek (api.deepseek.com).
 * Un modelo llamado "deepseek-*" servido por OpenCode Go, OpenRouter, NIM…
 * NO tiene tarifa peak: avisar ahí es un falso positivo.
 */
export function isOfficialDeepSeekApi(connection?: { tag?: string; url?: string }): boolean {
    if (!connection) return false;
    const url = String(connection.url || '').trim();
    const tag = String(connection.tag || '').toLowerCase();
    if (url) {
        try {
            return new URL(url).hostname.toLowerCase() === 'api.deepseek.com';
        } catch {
            return false;
        }
    }
    return tag.includes('deepseek');
}
