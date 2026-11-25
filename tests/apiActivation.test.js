/**
 * Wave 063 — un body vacío/inválido en los checks pasivos NO debe tumbar la
 * activación (el bug real: SyntaxError de res.json() sin await dentro del try).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');

const vscodeStub = {
    workspace: {
        workspaceFolders: [],
        getConfiguration: () => ({
            get: (key, fallback) => (key === 'connectorUrl' ? 'http://127.0.0.1:9' : fallback)
        })
    },
    window: {},
    Uri: {}
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === 'vscode') return vscodeStub;
    return originalLoad.call(this, request, parent, isMain);
};
const api = require(path.join(__dirname, '..', 'out', 'core', 'api.js'));
Module._load = originalLoad;

const originalFetch = global.fetch;
test.after(() => {
    global.fetch = originalFetch;
});

test('wave 063: fetchWorkspaceList/fetchWaveCurrent toleran body vacío', async () => {
    global.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => {
            throw new SyntaxError('Unexpected end of JSON input');
        }
    });

    await assert.doesNotReject(() => api.fetchWorkspaceList());
    await assert.doesNotReject(() => api.fetchWaveCurrent('/tmp/ws'));
    assert.equal(await api.fetchWorkspaceList(), null);
    assert.equal(await api.fetchWaveCurrent('/tmp/ws'), null);
});

test('wave 063: JSON válido sigue devolviendo el objeto', async () => {
    global.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: [1] })
    });
    assert.deepEqual(await api.fetchWorkspaceList(), { success: true, data: [1] });
});
