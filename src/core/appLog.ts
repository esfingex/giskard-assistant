/**
 * Giskard Assistant VSCode Extension — Core: Log de auditoría del programa
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 044: hasta hoy el ciclo del chat (tarjetas, aprobaciones, descartes,
 * cortes de proveedor) vivía SOLO en pills del webview — muere al recargar y
 * el operador "estaba a ciegas" revisando el log. Este sink escribe en el
 * canal persistente "Giskard Assistant" (OutputChannel del host, session-wide)
 * y recibe eventos tant del host como del webview (via diagEvent postMessage).
 * Todo local — el sink puede ser null (antes de la activación del canal).
 */

type AppLogSink = (line: string) => void;

let sink: AppLogSink | null = null;

export function setAppLogSink(next: AppLogSink | null): void {
    sink = next;
}

function nowStamp(): string {
    const d = new Date();
    const pad = (x: number) => String(x).padStart(2, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function appendAppLog(line: string): void {
    if (!sink) return;
    const clean = String(line || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 300);
    if (!clean) return;
    sink(`[${nowStamp()}] ${clean}`);
}
