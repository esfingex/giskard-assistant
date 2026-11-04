/**
 * Wave 026 R1 — secciones files.exclude/search.exclude con valores objeto.
 * Antes las entradas de tipo objeto (con condición "when") se ignoraban
 * por completo: el agente veía lo que el editor tenía oculto. Ahora se
 * aplanan por su clave (el `when` dinámico no se evalúa — fail-safe).
 * Mockea vscode con el patrón del repo (freePreset/unavailableModels).
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const Module = require('node:module');

const PROJECT = 'gestor-ws';

let filesExclude = {};
let searchExclude = {};

const vscodeMock = {
    workspace: {
        workspaceFolders: [{ uri: { fsPath: `/tmp/giskard-tests/${PROJECT}`, name: PROJECT, index: 0 } }],
        getConfiguration: (section) => ({
            get: (key, defaultValue) => {
                if (section === 'files' && key === 'exclude') return filesExclude;
                if (section === 'search' && key === 'exclude') return searchExclude;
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

const { setConnectionStore } = require('../out/core/api.js');
const { getExclusionPatterns } = require('../out/core/api.js');
Module._load = originalLoad;

test.after(() => {
    filesExclude = {};
    searchExclude = {};
});

test('las entradas objeto de files.exclude se aplanan por su clave', () => {
    filesExclude = { '**/*.js': { when: '$(basename).js' }, '**/.cache': true, 'apagado': false };    setConnectionStore({
        getAll: () => [],
        getActive: () => null,
        getExclusionPatterns: () => []
    });

    const patterns = getExclusionPatterns();

    assert.ok(patterns.includes('**/*.js'), 'el patrón con `when` objeto entra');
    assert.ok(patterns.includes('**/.cache'), 'el booleano true sigue entrando');
    assert.ok(!patterns.includes('apagado'), 'el booleano false no entra');
});

test('los valores chatter (string/número/arreglo) no entregan patrones', () => {
    filesExclude = { raro1: 'no-booleano', raro2: 1, raro3: [], ok: true };
    searchExclude = {};
    setConnectionStore({
        getAll: () => [],
        getActive: () => null,
        getExclusionPatterns: () => []
    });

    const patterns = getExclusionPatterns();

    assert.ok(!patterns.includes('raro1'));
    assert.ok(!patterns.includes('raro2'));
    assert.ok(!patterns.includes('raro3'));
    assert.ok(patterns.includes('ok'));
});

test('search.exclude objeto se fusiona con files.exclude y el store, con dedupe', () => {
    filesExclude = { '**/*.js': { when: 'x' }, compartido: true };
    searchExclude = { '**/out': { when: 'y' }, compartido: true };
    setConnectionStore({
        getAll: () => [],
        getActive: () => null,
        getExclusionPatterns: () => ['node_modules', 'compartido']
    });

    const patterns = getExclusionPatterns();

    assert.ok(patterns.includes('node_modules'), 'store del proyecto');
    assert.ok(patterns.includes('**/*.js'), 'files.exclude');
    assert.ok(patterns.includes('**/out'), 'search.exclude');
    assert.equal(patterns.filter((p) => p === 'compartido').length, 1, 'dedupe de la fusión');
});
