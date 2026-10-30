/**
 * Wave 019 — bloqueo persistente de modelos no disponibles (404 de cuenta).
 *
 * Un modelo que el proveedor rechaza para la cuenta/API key (p. ej. NIM 404
 * "not found for account") no debe poder re-habilitarse sin desbloqueo
 * explícito, ni reaparecer en el picker/árbol tras reiniciar VS Code.
 */
const test = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');

// ── vscode mock (mismo patrón que toolExclusions.test.js) ───────────────────
const vscodeMock = {
    workspace: {
        workspaceFolders: [{ uri: { fsPath: '/tmp/ws' }, name: 'ws', index: 0 }],
        getConfiguration: () => ({ get: (_k, d) => d, update: async () => {} }),
        onDidChangeConfiguration: () => ({ dispose() {} })
    },
    window: {
        showInformationMessage: async () => undefined,
        showWarningMessage: async () => undefined
    },
    EventEmitter: class {
        constructor() {
            this._listeners = new Set();
        }
        get event() {
            return (listener) => {
                this._listeners.add(listener);
                return { dispose: () => this._listeners.delete(listener) };
            };
        }
        fire(value) {
            this._listeners.forEach((listener) => listener(value));
        }
        dispose() {}
    },
    ThemeIcon: class {},
    TreeItem: class {},
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    Uri: { file: (p) => ({ fsPath: p }) },
    commands: {
        registerCommand: () => ({ dispose() {} }),
        executeCommand: async () => {}
    }
};

function makeContext(initial = {}) {
    const state = new Map(Object.entries(initial));
    return {
        globalState: {
            get: (key, fallback) => (state.has(key) ? state.get(key) : fallback),
            update: async (key, value) => {
                state.set(key, value);
            },
            keys: () => [...state.keys()],
            setKeysForSync: () => {}
        },
        secrets: { get: async () => undefined, store: async () => {}, delete: async () => {} },
        workspaceState: { get: () => undefined, update: async () => {} },
        subscriptions: [],
        extensionUri: { fsPath: '/tmp' },
        extensionMode: 1,
        __state: state
    };
}

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === 'vscode') return vscodeMock;
    return originalLoad.call(this, request, parent, isMain);
};
const { ConnectionStore } = require('../out/core/connectionStore.js');
Module._load = originalLoad;

const ENABLED = 'giskard_enabled_chat_models_v1';
const ACTIVE = 'giskard_active_chat_model';
const INITIALIZED = 'giskard_initialized_v1';

test('markModelUnavailable bloquea el modelo, lo saca de habilitados y limpia el activo', async () => {
    const ctx = makeContext({
        [ENABLED]: ['nvidia/muerto', 'deepseek/vivo'],
        [ACTIVE]: 'nvidia/muerto'
    });
    const store = new ConnectionStore(ctx);
    await store.markModelUnavailable('nvidia/muerto', 'HTTP 404');

    assert.equal(store.isModelUnavailable('nvidia/muerto'), true);
    assert.deepEqual(store.getEnabledModels(), ['deepseek/vivo']);
    assert.ok(!store.getActiveChatModel()); // limpiado, no apunta al modelo muerto

    const entries = store.getUnavailableModels();
    assert.equal(entries.length, 1);
    assert.equal(entries[0].model, 'nvidia/muerto');
    assert.equal(entries[0].reason, 'HTTP 404');
    assert.ok(entries[0].at);
});

test('re-marcar conserva el timestamp original y no duplica la entrada', async () => {
    const ctx = makeContext({ [ENABLED]: [] });
    const store = new ConnectionStore(ctx);
    await store.markModelUnavailable('m1', '404');
    const first = store.getUnavailableModels()[0].at;
    await new Promise((r) => setTimeout(r, 5));
    await store.markModelUnavailable('m1', 'otro motivo');

    const entries = store.getUnavailableModels();
    assert.equal(entries.length, 1);
    assert.equal(entries[0].at, first);
    assert.equal(entries[0].reason, 'otro motivo');
});

test('toggleModelEnabled no habilita un modelo bloqueado', async () => {
    const ctx = makeContext({ [ENABLED]: ['a'] });
    const store = new ConnectionStore(ctx);
    await store.markModelUnavailable('b', '404');

    const result = await store.toggleModelEnabled('b');
    assert.equal(result, false);
    assert.deepEqual(store.getEnabledModels(), ['a']);
});

test('clearUnavailableModel desbloquea y permite habilitar de nuevo', async () => {
    const ctx = makeContext({ [ENABLED]: ['a'] });
    const store = new ConnectionStore(ctx);
    await store.markModelUnavailable('b', '404');
    await store.clearUnavailableModel('b');

    assert.equal(store.isModelUnavailable('b'), false);
    assert.equal(await store.toggleModelEnabled('b'), true);
    assert.deepEqual(store.getEnabledModels(), ['a', 'b']);
});

test('setEnabledModels descarta modelos bloqueados (bulk-set)', async () => {
    const ctx = makeContext({ [ENABLED]: [] });
    const store = new ConnectionStore(ctx);
    await store.markModelUnavailable('bloqueado', '404');

    store.setEnabledModels(['ok', 'bloqueado', '']);
    assert.deepEqual(store.getEnabledModels(), ['ok']);
});

test('init limpia el modelo activo huérfano al arrancar la sesión', async () => {
    const ctx = makeContext({
        [INITIALIZED]: true,
        [ACTIVE]: 'modelo/retirado',
        [ENABLED]: ['otro/modelo']
    });
    const store = new ConnectionStore(ctx);
    await store.init();
    assert.equal(ctx.__state.get(ACTIVE), '');
});

test('init conserva el modelo activo vigente', async () => {
    const ctx = makeContext({
        [INITIALIZED]: true,
        [ACTIVE]: 'otro/modelo',
        [ENABLED]: ['otro/modelo']
    });
    const store = new ConnectionStore(ctx);
    await store.init();
    assert.equal(ctx.__state.get(ACTIVE), 'otro/modelo');
});
