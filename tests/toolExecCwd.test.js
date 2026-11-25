/**
 * Wave 058 — handleToolExec manda cwd del workspace al /exec.
 * Mockea vscode + fetch; ejercita el handler compilado.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');

const workspaceRoot = '/tmp/giskard-exec-workspace';

const vscodeStub = {
    workspace: {
        isTrusted: true,
        workspaceFolders: [{ uri: { fsPath: workspaceRoot }, name: 'demo' }],
        getConfiguration: () => ({ get: (_key, fallback) => fallback }),
        asRelativePath: (uri) => String((uri && uri.fsPath) || uri),
        fs: { readFile: async () => new Uint8Array() }
    },
    window: {
        showErrorMessage: () => {},
        showInformationMessage: () => {},
        showTextDocument: async () => {}
    },
    Uri: {
        file: (p) => ({ fsPath: p, scheme: 'file' }),
        joinPath: (...parts) => ({ fsPath: parts.join('/') })
    },
    Position: class {},
    Range: class {},
    WorkspaceEdit: class {},
    FileType: { Directory: 1, File: 2 }
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === 'vscode') return vscodeStub;
    return originalLoad.call(this, request, parent, isMain);
};
const handlers = require(path.join(__dirname, '..', 'out', 'adapters', 'toolHandlers.js'));
Module._load = originalLoad;

const originalFetch = global.fetch;
test.after(() => {
    global.fetch = originalFetch;
});

test('wave 058: handleToolExec manda cwd del workspace', async () => {
    let captured;
    global.fetch = async (url, init) => {
        captured = { url: String(url), body: JSON.parse(String(init.body)) };
        return {
            ok: true,
            status: 200,
            statusText: 'OK',
            headers: { get: () => 'application/json' },
            text: async () => JSON.stringify({ success: true, data: 'ok' })
        };
    };

    const posted = [];
    const view = { webview: { postMessage: (message) => posted.push(message) } };
    await handlers.handleToolExec(view, 'npm', ['test'], 7);

    assert.equal(captured.body.command, 'npm');
    assert.deepEqual(captured.body.args, ['test']);
    assert.equal(captured.body.cwd, workspaceRoot);
    assert.equal(posted.pop().output, 'ok');
});
