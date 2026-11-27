/**
 * Giskard Assistant VSCode Extension — Core: mensajes de error sin any
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 111: con `any` prohibido, los catch reciben `unknown`. Estos helpers
 * concentran la extracción segura del mensaje y el chequeo de abort.
 */

export function errMsg(err: unknown): string {
    if (err instanceof Error) return err.message;
    if (typeof err === 'string') return err;
    return String(err ?? '');
}

export function isAbortErr(err: unknown): boolean {
    return err instanceof Error && err.name === 'AbortError';
}
