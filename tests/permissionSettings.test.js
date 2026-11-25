/**
 * Wave 065 — tuerca de permisos: el host valida y persiste; nunca guarda
 * raíces relativas, sensibles ni "/" en un workspace no confiable.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');

const store = {
    toolPermissions: 'ask',
    workspaceSandbox: true,
    toolApprovalTimeout: 0,
    allowedWriteRoots: []
};
const updates = [];
const posted = [];
let trusted = true;

const config = {
    get: (key, fallback) => (key in store ? store[key] : fallback),
    update: async (key, value) => {
        store[key] = value;
        updates.push([key, value]);
    }
};
const vscodeStub = {
    workspace: {
        get isTrusted() {
            return trusted;
        },
        getConfiguration: () => config
    },
    ConfigurationTarget: { Global: 1 }
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === 'vscode') return vscodeStub;
    return originalLoad.call(this, request, parent, isMain);
};
const handlers = require(path.join(__dirname, '..', 'out', 'adapters', 'permissionSettingsHandlers.js'));
Module._load = originalLoad;

const view = { webview: { postMessage: (message) => posted.push(message) } };

test('wave 065: guarda settings válidas y sanea raíces', async () => {
    trusted = true;
    updates.length = 0;
    posted.length = 0;
    await handlers.handleSavePermissionSettings(view, {
        toolPermissions: 'auto',
        workspaceSandbox: false,
        toolApprovalTimeout: 9999,
        allowedWriteRoots: [
            '/tmp/extra-permitido',
            'relativa/no',
            '/',
            '/home/user/.ssh',
            '/tmp/extra-permitido'
        ]
    });

    assert.equal(store.toolPermissions, 'auto');
    assert.equal(store.workspaceSandbox, false);
    assert.equal(store.toolApprovalTimeout, 3600);
    assert.deepEqual(store.allowedWriteRoots, ['/tmp/extra-permitido']);
    assert.equal(updates.length, 4);
    assert.ok(posted.some((m) => m.type === 'permissionSettings' && m.saved === true));
});

test('wave 065: workspace no confiable fuerza ask + sandbox + sin raíces', async () => {
    trusted = false;
    store.toolPermissions = 'ask';
    store.workspaceSandbox = true;
    store.allowedWriteRoots = [];
    await handlers.handleSavePermissionSettings(view, {
        toolPermissions: 'auto',
        workspaceSandbox: false,
        toolApprovalTimeout: 10,
        allowedWriteRoots: ['/tmp/extra-permitido']
    });

    assert.equal(store.toolPermissions, 'ask');
    assert.equal(store.workspaceSandbox, true);
    assert.deepEqual(store.allowedWriteRoots, []);
});
