/**
 * Wave 020 — preset de arranque con modelos gratis de OpenRouter (`:free`).
 *
 * El comando `presetFreeModels` lista solo los `:free` vivos del catálogo,
 * excluye bloqueados por 404 (wave 019), no cambia el modelo activo y no
 * habilita nada que el operador no haya marcado. Fixture sintética: los ids
 * de la lista falsa no son modelos reales.
 */
const test = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');

// ── vscode mock (mismo patrón que unavailableModels.test.js) ────────────────
const handlers = {}; // commandId -> handler
let quickPickArgs = null; // { items, options }
let quickPickReturn = null; // valor que devolverá showQuickPick
let infoMessages = [];

const vscodeMock = {
    workspace: {
        workspaceFolders: [{ uri: { fsPath: '/tmp/ws' }, name: 'ws', index: 0 }],
        getConfiguration: () => ({ get: (_k, d) => d, update: async () => {} }),
        onDidChangeConfiguration: () => ({ dispose() {} })
    },
    window: {
        showInformationMessage: async (...args) => {
            infoMessages.push(args.join(' '));
            return undefined;
        },
        showWarningMessage: async () => undefined,
        showQuickPick: async (items, options) => {
            quickPickArgs = { items, options };
            return quickPickReturn;
        }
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
            this._listeners.forEach((l) => l(value));
        }
        dispose() {}
    },
    ThemeIcon: class {},
    TreeItem: class {},
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    Uri: { file: (p) => ({ fsPath: p }) },
    commands: {
        registerCommand: (id, fn) => {
            handlers[id] = fn;
            return { dispose() {} };
        },
        executeCommand: async () => {}
    }
};

// ── fixture del catálogo :free (el comando la consume vía openrouterProvider) ─
let fixtureFree = [];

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
    // Fixture del catálogo :free: interceptamos el módulo real para no tocar
    // la red. El resto del árbol de dependencias carga normal desde out/.
    if (request.includes('openrouterProvider')) {
        return {
            fetchOpenRouterFreeModels: async () => fixtureFree,
            fetchOpenRouterModels: async () => fixtureFree,
            clearOpenRouterModelCache: () => {},
            OPENROUTER_DEFAULT_URL: 'https://openrouter.ai/api/v1'
        };
    }
    return originalLoad.call(this, request, parent, isMain);
};

const { ConnectionStore } = require('../out/core/connectionStore.js');
const { registerTreeCommands } = require('../out/adapters/treeCommands.js');
Module._load = originalLoad;

const ENABLED = 'giskard_enabled_chat_models_v1';
const ACTIVE = 'giskard_active_chat_model';

/** Monta store + captura de handlers de treeCommands para cada test. */
function makeHarness() {
    for (const k of Object.keys(handlers)) delete handlers[k];
    infoMessages = [];
    quickPickArgs = null;
    quickPickReturn = null;
    const store = new ConnectionStore(makeContext({ [ENABLED]: [], [ACTIVE]: 'org/base:free' }));
    const ctx = {
        store,
        localModelsTree: { refresh() {} },
        remoteConnsTree: { refresh() {} },
        fileExclusionsTree: { refresh() {} },
        modelSettingsProvider: { refresh() {} },
        provider: { refreshState: async () => {} }
    };
    registerTreeCommands(ctx);
    const command = handlers['giskard-assistant.presetFreeModels'];
    assert.ok(command, 'el comando presetFreeModels debe estar registrado');
    // Guarda referencia al store para aserciones de cada test
    return { store, command };
}

async function addOpenRouter(store) {
    await store.addConnection(
        'OpenRouter API',
        'remote',
        'https://openrouter.ai/api/v1',
        'openrouter',
        'sk-test'
    );
}

test('QuickPick ofrece solo los :free no bloqueados y cancelar no toca nada', async () => {
    const { store, command } = makeHarness();
    await addOpenRouter(store);
    fixtureFree = ['prov/a:free', 'prov/b:free', 'prov/c:free'];
    await store.markModelUnavailable('prov/b:free', 'HTTP 404');

    quickPickReturn = undefined; // el operador cancela
    await command();

    const offered = quickPickArgs.items.map((it) => it.label);
    assert.deepEqual(offered.sort(), ['prov/a:free', 'prov/c:free']);
    assert.deepEqual(store.getEnabledModels(), []); // cancelado = sin efecto
});

test('aceptar la selección habilita solo lo elegido y el activo no cambia', async () => {
    const { store, command } = makeHarness();
    await addOpenRouter(store);
    fixtureFree = ['prov/a:free', 'prov/b:free'];
    quickPickReturn = [{ model: 'prov/b:free' }];
    const activeAntes = store.getActiveChatModel();

    await command();

    assert.deepEqual(store.getEnabledModels(), ['prov/b:free']);
    assert.equal(store.getActiveChatModel(), activeAntes); // ni siquiera lo toca
});

test('segunda corrida cuenta "ya habilitados" y no duplica la lista', async () => {
    const { store, command } = makeHarness();
    await addOpenRouter(store);
    fixtureFree = ['prov/a:free', 'prov/b:free'];
    quickPickReturn = [{ model: 'prov/a:free' }, { model: 'prov/b:free' }];

    await command();
    assert.deepEqual(store.getEnabledModels().sort(), ['prov/a:free', 'prov/b:free']);

    await command(); // misma selección de nuevo
    assert.deepEqual(store.getEnabledModels().sort(), ['prov/a:free', 'prov/b:free']);
    assert.equal(infoMessages.length, 2);
    assert.match(infoMessages[1], /0 habilitado\(s\), 2 ya lo estaban/);
});

test('catálogo sin :free sale informativo sin abrir QuickPick', async () => {
    const harness = makeHarness();
    await addOpenRouter(harness.store);
    fixtureFree = [];
    await harness.command();
    assert.equal(quickPickArgs, null);
    assert.match(infoMessages[infoMessages.length - 1], /no tiene modelos :free/);
});

test('conexión no-OpenRouter aviso genérico, sin fetch ni QuickPick', async () => {
    const harness = makeHarness();
    fixtureFree = ['prov/a:free'];
    await harness.store.addConnection('Ollama local', 'local', 'http://127.0.0.1:11434', 'ollama');
    await harness.command();
    assert.equal(quickPickArgs, null);
    assert.match(infoMessages[infoMessages.length - 1], /conexión OpenRouter/);
});

test('todos los :free bloqueados avisa reactivación y no abre QuickPick', async () => {
    const harness = makeHarness();
    await addOpenRouter(harness.store);
    fixtureFree = ['prov/a:free'];
    await harness.store.markModelUnavailable('prov/a:free', 'HTTP 404');
    await harness.command();
    assert.equal(quickPickArgs, null);
    assert.match(infoMessages[infoMessages.length - 1], /bloqueados/);
});
