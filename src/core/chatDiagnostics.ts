/**
 * Giskard Assistant VSCode Extension — Core: Diagnósticos del chat
 * Copyright (C) 2025-2026 Giskard Assistant Project
 *
 * Wave 036: observabilidad LOCAL y opt-in del streaming (estábamos a
 * ciegas: sin TTFB, sin tokens/s, sin finish_reason, sin errores por
 * proveedor). Anillo en memoria de los últimos eventos + formato legible
 * para el canal "Giskard Diagnostics". Sin vscode, sin red: si está
 * deshabilitado, recordDiag es no-op (privacidad por defecto).
 */

export type DiagKind = 'start' | 'firstToken' | 'end' | 'error' | 'info';

export interface DiagEvent {
    /** epoch ms del evento */
    t: number;
    kind: DiagKind;
    model?: string;
    provider?: string;
    detail?: string;
    /** duración en ms (firstToken = TTFB; end = duración total) */
    ms?: number;
}

const RING_MAX = 200;

let enabled = false;
let ring: DiagEvent[] = [];

export function setDiagnosticsEnabled(on: boolean): void {
    enabled = Boolean(on);
    if (!enabled) ring = [];
}

export function isDiagnosticsEnabled(): boolean {
    return enabled;
}

export function resetDiagnostics(): void {
    ring = [];
}

export function recordDiag(event: Omit<DiagEvent, 't'>): void {
    if (!enabled) return;
    ring.push({ ...event, t: Date.now() });
    if (ring.length > RING_MAX) ring = ring.slice(-RING_MAX);
}

export function recentDiag(n = 50): DiagEvent[] {
    return ring.slice(-Math.max(1, Math.min(n, RING_MAX)));
}

const KIND_TAG: Record<DiagKind, string> = {
    start: '▶ inicio',
    firstToken: '⚡ primer token',
    end: '✔ fin',
    error: '✖ error',
    info: 'ℹ'
};

function hhmmss(t: number): string {
    const d = new Date(t);
    const pad = (x: number) => String(x).padStart(2, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** Resumen de sesión: conteos, TTFB medio y throughput estimado (chars/s). */
export function summarizeDiag(): string {
    const starts = ring.filter((e) => e.kind === 'start').length;
    const ends = ring.filter((e) => e.kind === 'end');
    const errors = ring.filter((e) => e.kind === 'error').length;
    const ttfs = ring
        .filter((e) => e.kind === 'firstToken' && typeof e.ms === 'number')
        .map((e) => e.ms as number);
    const ttfbAvg = ttfs.length ? Math.round(ttfs.reduce((a, b) => a + b, 0) / ttfs.length) : null;
    const durations = ends.filter((e) => typeof e.ms === 'number' && (e.ms as number) > 0);
    const chars = durations.reduce((sum, e) => {
        const m = /chars=(\d+)/.exec(e.detail || '');
        return sum + (m ? Number(m[1]) : 0);
    }, 0);
    const totalMs = durations.reduce((sum, e) => sum + (e.ms as number), 0);
    const cps = totalMs > 0 ? Math.round((chars / totalMs) * 1000) : null;
    const lines = [
        `turnos iniciados: ${starts} · terminados: ${ends.length} · errores: ${errors}`,
        ttfbAvg !== null ? `TTFB medio: ${ttfbAvg}ms` : 'TTFB medio: (sin datos)',
        cps !== null ? `throughput estimado: ~${cps} chars/s` : 'throughput: (sin datos)'
    ];
    return lines.join(' · ');
}

export function formatDiagnostics(n = 50): string {
    if (!enabled) return 'Diagnósticos deshabilitados (setting giskard-assistant.diagnostics).';
    const header = summarizeDiag();
    const events = recentDiag(n).map((e) => {
        const parts = [hhmmss(e.t), KIND_TAG[e.kind] || e.kind];
        if (e.model) parts.push(e.model);
        if (e.provider) parts.push(`[${e.provider}]`);
        if (typeof e.ms === 'number') parts.push(`${e.ms}ms`);
        if (e.detail) parts.push(e.detail);
        return parts.join(' · ');
    });
    return [header, '─'.repeat(48), ...events].join('\n');
}
