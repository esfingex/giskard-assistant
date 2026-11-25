/**
 * Giskard Assistant VSCode Extension — Core: diagnósticos del editor
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 104: el chequeo del agente deja de duplicar linters. Primero usa lo que
 * publican las extensiones del editor (ESLint, Pylance, rust-analyzer, gopls…)
 * vía `vscode.languages.getDiagnostics`; el comando del proyecto queda como
 * fallback cuando no hay language server. Este módulo es puro (formato y
 * conteo) para testearlo con node:test.
 */

export type DiagnosticSeverityName = 'error' | 'warning' | 'info' | 'hint';

export interface DiagnosticItem {
    file: string;
    /** 1-based, como lo ve el usuario. */
    line: number;
    /** 1-based. */
    column: number;
    severity: DiagnosticSeverityName;
    message: string;
    source?: string;
}

export function formatDiagnostic(d: DiagnosticItem): string {
    const where = `${d.file}:${d.line}:${d.column}`;
    const origin = d.source ? ` (${d.source})` : '';
    return `${where} ${String(d.severity).toUpperCase()} ${d.message}${origin}`;
}

export function formatDiagnostics(items: DiagnosticItem[], max = 20): string {
    return (items || [])
        .slice(0, max)
        .map((d) => formatDiagnostic(d))
        .join('\n');
}

export function countBySeverity(items: DiagnosticItem[]): { errors: number; warnings: number } {
    let errors = 0;
    let warnings = 0;
    for (const d of items || []) {
        if (d.severity === 'error') errors++;
        else if (d.severity === 'warning') warnings++;
    }
    return { errors, warnings };
}

/** Sólo los que bloquean: errores (los warnings se informan, no fallan). */
export function onlyErrors(items: DiagnosticItem[]): DiagnosticItem[] {
    return (items || []).filter((d) => d.severity === 'error');
}

/** Resumen de una línea para el log/tarjeta. */
export function summarize(items: DiagnosticItem[]): string {
    const { errors, warnings } = countBySeverity(items);
    if (!errors && !warnings) return 'sin diagnósticos';
    return `${errors} error(es) · ${warnings} warning(s)`;
}
