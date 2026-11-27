/**
 * Wave 037 — auditoría del cambio del agente: cascade de providers en
 * paralelo (Promise.allSettled) con PRIORIDAD de orden. Test contra el
 * módulo REAL (out/core/providers/index.js) con fetch stubbeado — el
 * providerRouter.test.js pre-existente prueba una RÉPLICA inline del
 * ruteo, no este módulo.
 *
 * Semántica exigida: el resultado es el PRIMER listado no-vacío según el
 * ORDEN de prioridad original (custom → nvidia → deepseek → kimi → qwen →
 * openrouter), nunca el primero que responde.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');

// providers → modelList → api ⇒ requiere vscode al cargar (mock del repo).
const vscodeMock = {
    workspace: {
        workspaceFolders: [{ uri: { fsPath: '/tmp/giskard-tests/ws', name: 'ws', index: 0 } }],
        getConfiguration: () => ({ get: (_k, d) => d, update: async () => {} }),
        onDidChangeConfiguration: () => ({ dispose() {} })
    },
    window: {},
    EventEmitter: class {},
    Uri: { file: (p) => ({ fsPath: p }) }
};
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === 'vscode') return vscodeMock;
    return originalLoad.call(this, request, parent, isMain);
};

const { fetchModelsForProvider, clearNvidiaModelCache, clearOpenRouterModelCache } = require(
    path.join(__dirname, '..', 'out', 'core', 'providers', 'index.js')
);
Module._load = originalLoad;

/** Los caches de sesión must die entre tests (nvidia + openrouter). */
function clearAllProviderCaches() {
    clearNvidiaModelCache();
    clearOpenRouterModelCache();
}

const origFetch = global.fetch;

/** Stub: registra URLs y responde por escenarios (URL + número de llamada). */
function installFetch(mode, respondByUrlCount) {
    const seen = [];
    const counters = new Map();
    global.fetch = async (url) => {
        const key = String(url);
        const n = (counters.get(key) || 0) + 1;
        counters.set(key, n);
        seen.push(key);
        return mode === 'reject'
            ? Promise.reject(new Error('net down'))
            : Promise.resolve(respondByUrlCount(key, n));
    };
    return seen;
}
const res = (payload) => ({ ok: true, status: 200, json: async () => payload });
const jsonOne = (id) => res({ object: 'list', data: [{ id }] });

test.after(() => {
    global.fetch = origFetch;
});

test('prioridad: el primer fetcher no-vacío EN ORDEN gana, aunque todos respondan', async () => {
    clearAllProviderCaches();
    const seen = installFetch('ok', (key, n) => jsonOne(`C${n}-${key.slice(-12)}`));
    const models = await fetchModelsForProvider('http://127.0.0.1:9001', 'unknown-tag', 'sk-test', 'remote');

    // El ganador es el resultado del PRIMER fetcher del orden (custom sobre
    // {base}/v1/models, llamada 1), no el de un slot posterior.
    assert.match(models[0], /^C1-/, 'gana el slot 1 (custom), no un posterior');
    assert.ok(
        seen.some((u) => u.includes('/v1/models')),
        'custom pidió /v1/models'
    );
    assert.ok(seen.length >= 6, 'los 6 fetchers corrieron en paralelo');
});

test('prioridad con vacío en el slot 1: gana la PRIMERA respuesta no-vacía del orden', async () => {
    clearAllProviderCaches();
    installFetch('ok', (key, n) => {
        if (key.endsWith('/models') && !key.includes('/v1/')) return jsonOne('NVX');
        // {base}/v1/models: la 1ra llamada (custom) vacía, las siguientes con contenido.
        return n === 1 ? res({ object: 'list', data: [] }) : jsonOne(`M${n}`);
    });
    const models = await fetchModelsForProvider('http://127.0.0.1:9002', 'unknown-tag', 'sk-test', 'remote');
    // El slot 1 (custom) agregó vacío en su 1ra URL y cayó a su 2da URL
    // ('/models', que responde NVX): su lista final fue la primera no-vacía
    // del orden — y ningún slot posterior (M2..M5) la pisó.
    assert.equal(models[0], 'NVX', 'gana el primer slot no-vacío del orden');
    assert.ok(
        models.every((m) => m === 'NVX'),
        'un solo proveedor ganó la respuesta'
    );
});

test('todas las requests fallan: [] sin lanzar (allSettled tolerante)', async () => {
    clearAllProviderCaches();
    installFetch('reject');
    const models = await fetchModelsForProvider('http://127.0.0.1:9003', 'unknown-tag', 'sk-test', 'remote');
    assert.deepEqual(models, []);
});

test('todas vuelven vacías: [] igual que la cascada serial original', async () => {
    clearAllProviderCaches();
    installFetch('ok', () => res({ object: 'list', data: [] }));
    const models = await fetchModelsForProvider('http://127.0.0.1:9004', 'unknown-tag', 'sk-test', 'remote');
    assert.deepEqual(models, []);
});
