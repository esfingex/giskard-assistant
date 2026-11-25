/**
 * Cassettes de proveedor (patrón tomado de @opencode/http-recorder).
 *
 * Graba la respuesta real una vez y la reproduce determinista. A diferencia de
 * un mock a mano, valida que el request siga siendo el mismo: si cambia el
 * system prompt, el replay FALLA con diff en vez de pasar de casualidad.
 */
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';

/** Hash estable de los mensajes (orden de claves normalizado). */
export function hashMessages(messages) {
    const stable = (value) => {
        if (Array.isArray(value)) return value.map(stable);
        if (value && typeof value === 'object') {
            const out = {};
            for (const key of Object.keys(value).sort()) out[key] = stable(value[key]);
            return out;
        }
        return value;
    };
    return createHash('sha256').update(JSON.stringify(stable(messages || []))).digest('hex');
}

/** Texto plano de los mensajes, para las aserciones `mustContain`. */
export function messagesToText(messages) {
    return (messages || [])
        .map((m) => String((m && m.content) || ''))
        .join('\n')
        .slice(0, 200_000);
}

export function buildCassette({ name, body, chunks, mustContain = [] }) {
    const messages = (body && body.messages) || [];
    return {
        name,
        recordedAt: new Date().toISOString(),
        request: {
            model: (body && body.model) || '',
            messagesHash: hashMessages(messages),
            chars: messagesToText(messages).length,
            mustContain
        },
        response: { chunks }
    };
}

/**
 * Compara un request entrante con lo grabado.
 * Devuelve { ok, error } — error explica QUÉ cambió (modelo, hash, substrings).
 */
export function validateRequest(cassette, body, options = {}) {
    const expected = cassette.request || {};
    const messages = (body && body.messages) || [];
    const model = (body && body.model) || '';
    if (expected.model && model !== expected.model) {
        return { ok: false, error: `modelo distinto: cassette='${expected.model}' request='${model}'` };
    }
    const hash = hashMessages(messages);
    // `lenient`: mientras el prompt todavía se ajusta, se valida sólo modelo y
    // mustContain; el hash estricto queda para cuando el prompt se estabiliza.
    if (!options.lenient && expected.messagesHash && hash !== expected.messagesHash) {
        return {
            ok: false,
            error:
                `cambió el request (hash ${hash.slice(0, 12)} vs ${expected.messagesHash.slice(0, 12)}): ` +
                'si el cambio de prompt es intencional, borrá el cassette y volvé a grabarlo'
        };
    }
    const text = messagesToText(messages);
    for (const needle of expected.mustContain || []) {
        if (!text.includes(needle)) {
            return { ok: false, error: `falta en el request: "${needle}"` };
        }
    }
    return { ok: true };
}

export async function loadCassette(file) {
    return JSON.parse(await fs.readFile(file, 'utf8'));
}

export async function saveCassette(dir, cassette) {
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, `${cassette.name}.json`);
    await fs.writeFile(file, JSON.stringify(cassette, null, 2) + '\n', 'utf8');
    return file;
}

/** Busca, entre los cassettes del directorio, uno cuyo request coincida. */
export async function findCassette(dir, body, options = {}) {
    let files = [];
    try {
        files = (await fs.readdir(dir)).filter((f) => f.endsWith('.json'));
    } catch {
        return { cassette: null, errors: [] };
    }
    const errors = [];
    for (const f of files.sort()) {
        const cassette = await loadCassette(path.join(dir, f));
        const check = validateRequest(cassette, body, options);
        if (check.ok) return { cassette, errors };
        errors.push(`${f}: ${check.error}`);
    }
    return { cassette: null, errors };
}
