/**
 * Giskard Assistant VSCode Extension — Core: URLs locales/loopback
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 108: los proveedores locales OpenAI-compatibles (LM Studio, vLLM,
 * el proveedor falso del harness) no piden API key. Antes el chat rechazaba
 * cualquier conexión remota sin key; ahora loopback se acepta sin key.
 */

export function isLoopbackUrl(url: string | undefined | null): boolean {
    const raw = String(url || '').trim();
    if (!raw) return false;
    try {
        const host = new URL(raw).hostname.toLowerCase();
        return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
    } catch {
        return false;
    }
}
