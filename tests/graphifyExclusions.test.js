/**
 * Wave 021 — Graphify LTM respeta File Exclusions.
 *
 * runGraphify indexa vía `POST /project/map` de giskard-sys enviando los
 * patrones activos (store del proyecto + `files.exclude` + `search.exclude`),
 * persiste el set por proyecto (best-effort) y reporta fallos con honestidad
 * (ya no existe el falso mensaje de éxito cuando el backend está caído).
 * Mockea `vscode` y el `fetch` global; fixture sintética sobre tmpdir.
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const Module = require('node:module');

// ── workspace sintético (tmpdir: sin rutas de usuario) ──────────────────────
const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'giskard-graphify-ws-'));
const wsPath = path.join(wsRoot, 'gestor');
fs.mkdirSync(wsPath, { recursive: true });

// ── vscode mock (patrón freePreset/unavailableModels) ───────────────────────
let filesExclude = { dist_especial: true, apagado: false };

const vscodeMock = {
    workspace: {
        workspaceFolders: [{ uri: { fsPath: wsPath }, name: 'gestor', index: 0 }],
        getConfiguration: (section) => ({
            get: (key, defaultValue) => {
                if (section === 'files' && key === 'exclude' && filesExclude) {
                    return filesExclude;
                }
                return defaultValue;
            },
            update: async () => {}
        }),
        onDidChangeConfiguration: () => ({ dispose() {} })
    },
    window: {},
    EventEmitter: class {},
    ThemeIcon: class {},
    TreeItem: class {},
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    Uri: { file: (p) => ({ fsPath: p }) },
    commands: {}
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === 'vscode') return vscodeMock;
    return originalLoad.call(this, request, parent, isMain);
};

const { setConnectionStore, getExclusionPatterns } = require('../out/core/api.js');
const { runGraphify } = require('../out/adapters/knowledgeHandlers.js');
Module._load = originalLoad;
const origFetch = global.fetch;

/** Estado mutable por test: patrones del store y del `files.exclude`. */
let basePatterns = [];

// ── captura de llamadas HTTP ────────────────────────────────────────────────
let calls = [];
let mapRes = null;
let excludeRes = null;
let rejectWith = null;

const PROJECT_BASE = 'http://localhost:3500';

function setupFetch() {
    calls = [];
    rejectWith = null;
    mapRes = {
        ok: true,
        json: async () => ({ success: true, data: "Proyecto 'gestor' mapeado: 8 símbolos y 9 relaciones" })
    };
    excludeRes = { ok: true, json: async () => ({ success: true, data: [] }) };
    global.fetch = async (url, init) => {
        calls.push({ url: String(url), method: init ? init.method : undefined, init });
        if (rejectWith) throw rejectWith;
        if (String(url).endsWith('/project/map/exclude')) return excludeRes;
        if (String(url).endsWith('/project/map')) return mapRes;
        throw new Error('URL inesperada en fixture: ' + url);
    };
}

/** Espera corta: las microtasks del POST de persistencia fire-and-forget ya rindieron. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

/** Almacén falso: la voz que consume `api.getExclusionPatterns` + la base vacía que consulta `getConnectorUrl`. */
setConnectionStore({
    getExclusionPatterns: () => basePatterns,
    getAll: () => [],
    getActive: () => null
});

function makeView() {
    const messages = [];
    const view = {
        webview: {
            postMessage: (message) => {
                messages.push(message);
                return Promise.resolve(true);
            }
        }
    };
    return { view, messages };
}

test.after(() => {
    global.fetch = origFetch;
});

test('indexa vía /project/map con la fusión de exclusiones y respeta data.data', async () => {
    basePatterns = ['node_modules', 'backup_viejo'];
    setupFetch();
    const { view, messages } = makeView();

    await runGraphify({ view });
    await settle();

    const mapCall = calls.find((c) => c.url.endsWith('/project/map'));
    assert.ok(mapCall, 'debe llamar al endpoint /project/map');
    assert.equal(mapCall.method, 'POST');
    assert.ok(mapCall.url.startsWith(PROJECT_BASE + '/project/map'), 'URL con connector base');

    const headers = new Headers(mapCall.init.headers);
    assert.equal(headers.get('Content-Type'), 'application/json');
    assert.ok(headers.get('X-Client-Id'), 'header X-Client-Id presente');

    const body = JSON.parse(mapCall.init.body);
    assert.equal(body.path, wsPath);
    // Fusion store + files.exclude, sin el patrón apagado (false)
    const expected = getExclusionPatterns();
    assert.deepEqual(body.exclude, expected);
    assert.ok(body.exclude.includes('node_modules'), 'patrón del store presente');
    assert.ok(body.exclude.includes('dist_especial'), 'patrón de files.exclude fusionado');
    assert.ok(!body.exclude.includes('apagado'), 'files.exclude en false no entra');

    const tokens = messages
        .filter((m) => m.type === 'streamToken')
        .map((m) => m.token)
        .join('');
    assert.ok(tokens.includes('Indexando estructura del proyecto'), 'token inicial de indexado');
    assert.ok(tokens.includes('mapeado: 8 símbolos'), 'el mensaje reproduce data.data del backend');
    assert.ok(messages.some((m) => m.type === 'streamComplete'));
});

test('persiste exclusiones por proyecto con el basename y tolera fallo del endpoint', async () => {
    basePatterns = ['node_modules', 'dist_especial'];
    setupFetch();
    excludeRes = { ok: false, status: 404, json: async () => ({ success: false, error: 'no soportado' }) };
    const { view, messages } = makeView();

    await runGraphify({ view });
    await settle();

    const persistCall = calls.find((c) => c.url.endsWith('/project/map/exclude'));
    assert.ok(persistCall, 'best-effort: el intento de persistencia ocurre');
    assert.equal(persistCall.method, 'POST');
    const headers = new Headers(persistCall.init.headers);
    assert.ok(headers.get('X-Client-Id'), 'header X-Client-Id en persistencia');

    const body = JSON.parse(persistCall.init.body);
    assert.equal(body.project, path.basename(wsPath), 'proyecto = basename derivado como en giskard-sys');
    assert.deepEqual(body.exclude, getExclusionPatterns());

    // El fallo de persistencia no rompe ni degrada el indexado
    const tokens = messages
        .filter((m) => m.type === 'streamToken')
        .map((m) => m.token)
        .join('');
    assert.ok(tokens.includes('mapeado: 8 símbolos'), 'el indexado sigue OK');
});

test('sin patrones: no persiste y envía exclude vacío al map', async () => {
    basePatterns = [];
    filesExclude = null;
    setupFetch();
    const { view } = makeView();

    await runGraphify({ view });
    await settle();

    assert.ok(!calls.some((c) => c.url.endsWith('/project/map/exclude')), 'con 0 patrones no se persiste');
    const mapCall = calls.find((c) => c.url.endsWith('/project/map'));
    const body = JSON.parse(mapCall.init.body);
    assert.deepEqual(body.exclude, [], 'exclude vacío, sin literales inventados');
});

test('el endpoint antiguo /extensions/graphify/run ya no se contacta', async () => {
    basePatterns = ['node_modules'];
    setupFetch();
    const { view } = makeView();

    await runGraphify({ view });
    await settle();

    assert.ok(!calls.some((c) => c.url.includes('/extensions/graphify/run')), 'sin llamadas al CLI antiguo');
    assert.ok(
        calls.some((c) => c.url.endsWith('/project/map')),
        'solo el pipeline nuevo'
    );
});

test('red caída → aviso honesto, sin el falso mensaje de éxito', async () => {
    basePatterns = ['node_modules'];
    setupFetch();
    rejectWith = new Error('ECONNREFUSED');
    const { view, messages } = makeView();

    await runGraphify({ view });
    await settle();

    const tokens = messages
        .filter((m) => m.type === 'streamToken')
        .map((m) => m.token)
        .join('');
    assert.ok(tokens.includes('⚠️'), 'aviso de fallo');
    assert.ok(tokens.includes('No se pudo indexar'), 'explica que nada se indexó');
    assert.ok(!tokens.includes('persistente actualizado'), 'ya no existe el falso positivo de éxito');
    assert.ok(messages.some((m) => m.type === 'streamComplete'));
});

test('respuesta !ok del backend → aviso honesto', async () => {
    basePatterns = ['node_modules'];
    setupFetch();
    mapRes = { ok: false, status: 502, json: async () => ({ success: false, error: 'gate' }) };
    const { view, messages } = makeView();

    await runGraphify({ view });
    await settle();

    const tokens = messages
        .filter((m) => m.type === 'streamToken')
        .map((m) => m.token)
        .join('');
    assert.ok(tokens.includes('No se pudo indexar'), 'fallo reportado como tal');
    assert.ok(!tokens.includes('persistente actualizado'), 'sin mensaje falso');
});

test('wave 026: los patrones con globs no se prometen al índice y se avisa (BCF id 16)', async () => {
    basePatterns = ['node_modules', '*.log', 'logs/2023'];
    filesExclude = null;
    setupFetch();
    const { view, messages } = makeView();

    await runGraphify({ view });
    await settle();

    const mapCall = calls.find((c) => c.url.endsWith('/project/map'));
    assert.ok(mapCall, 'el indexado ocurre');
    const mapBody = JSON.parse(mapCall.init.body);
    assert.deepEqual(
        mapBody.exclude,
        ['node_modules', 'logs/2023'],
        'los globs no viajan al índice: el backend no puede honrarlos'
    );

    const persistCall = calls.find((c) => c.url.endsWith('/project/map/exclude'));
    assert.ok(persistCall, 'se persiste el set indexable');
    const persistBody = JSON.parse(persistCall.init.body);
    assert.deepEqual(persistBody.exclude, ['node_modules', 'logs/2023']);

    const tokens = messages
        .filter((m) => m.type === 'streamToken')
        .map((m) => m.token)
        .join('');
    assert.ok(
        tokens.includes('*.log') && tokens.includes('NO aplican'),
        'aviso honesto del patrón no aplicable'
    );
    assert.ok(tokens.includes('mapeado: 8 símbolos'), 'el indexado sigue OK');
});
