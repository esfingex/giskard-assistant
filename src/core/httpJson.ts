/**
 * Giskard Assistant VSCode Extension — Core: Lectura tolerante de envelopes HTTP
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 028: res.json() crudo convertía cualquier cuerpo no-JSON (proxy,
 * error del backend, HTML) en `Unexpected non-whitespace character after
 * JSON…` dentro de la pill de tools. Este helper verifica ok/CT y muestra
 * el cuerpo real, nunca el texto del SyntaxError. Sin dependencia de
 * vscode (el Response de fetch satisface la interfaz narrow).
 */

export interface MinimalResponse {
    ok: boolean;
    status: number;
    statusText: string;
    text(): Promise<string>;
    headers: { get(name: string): string | null };
}

/** ¿El header content-type declara JSON? (sin header = tolerante: se mira el cuerpo) */
export function declaresJson(res: MinimalResponse): boolean {
    const ct = res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-type') : null;
    return !ct || /json/i.test(ct);
}

/** Primeros `max` chars del cuerpo limpiados de saltos, para contextos de error. */
export function bodyPreview(text: string, max = 200): string {
    const flat = (text || '').replace(/\s+/g, ' ').trim();
    return flat.length > max ? flat.slice(0, max - 1) + '…' : flat;
}

/**
 * Lee un envelope {success, data?, error?}. FALLA con mensaje accionable
 * (HTTP status + preview del cuerpo) en vez de dejar pasar el SyntaxError
 * crudo de JSON.parse. El parseo del JSON interno también se tolera:
 * envelope malformado = error con preview.
 */
export async function readGiskardEnvelope(
    res: MinimalResponse
): Promise<{ success: boolean; data?: unknown; error?: string }> {
    if (!res.status || typeof res.status !== 'number') {
        throw new Error('respuesta sin status HTTP');
    }
    const text = await res.text().catch(() => '');
    if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText || ''} — ${bodyPreview(text)}`.trim());
    }
    if (!declaresJson(res) && !text.trim().startsWith('{')) {
        throw new Error(
            `HTTP ${res.status}: el backend no devolvió JSON (content-type: ${
                res.headers.get('content-type') || 'indefinido'
            }) — cuerpo: ${bodyPreview(text)}`
        );
    }
    try {
        const json = JSON.parse(text);
        if (json && typeof json === 'object') return json;
        throw new Error('no es un objeto');
    } catch {
        throw new Error(`HTTP ${res.status}: JSON inválido en la respuesta — cuerpo: ${bodyPreview(text)}`);
    }
}
