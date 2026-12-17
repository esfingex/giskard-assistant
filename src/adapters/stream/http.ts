/**
 * Giskard Assistant VSCode Extension — Stream HTTP helpers
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Headers de backend local y reintentos 429/5xx con Retry-After. Aislado del
 * transporte de cada backend.
 */

import { getClientId, getClientToken } from '../../core/api';

/** Headers de backend local: el token solo se envía si está configurado. */
export function giskardHeaders(extra: Record<string, string> = {}): Record<string, string> {
    const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        'X-Client-Id': getClientId(),
        ...extra
    };
    const token = getClientToken();
    if (token) headers['X-Client-Token'] = token;
    return headers;
}

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

function abortError(): Error {
    const err = new Error('Aborted');
    err.name = 'AbortError';
    return err;
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(abortError());
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            reject(abortError());
        };
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}

/** Reintenta 429/5xx respetando Retry-After y la cancelación del usuario. */
export async function fetchWithRetry(url: string, init: RequestInit, retries = 2): Promise<Response> {
    const signal = init.signal as AbortSignal | undefined;
    for (let attempt = 0; ; attempt++) {
        let response: Response;
        try {
            response = await fetch(url, init);
        } catch (err) {
            if (signal?.aborted || attempt >= retries) throw err;
            await sleepWithSignal((attempt + 1) * 1000, signal);
            continue;
        }
        if (response.ok || !RETRYABLE_STATUS.has(response.status) || attempt >= retries) {
            return response;
        }
        const retryAfter = Number(response.headers.get('retry-after') || 0);
        const waitMs = Math.min(
            15000,
            Math.max(1000, (retryAfter > 0 ? retryAfter : (attempt + 1) * 2) * 1000)
        );
        try {
            await response.body?.cancel();
        } catch {
            /* body ya consumido o sin stream */
        }
        await sleepWithSignal(waitMs, signal);
    }
}
