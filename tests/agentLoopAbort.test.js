/**
 * Wave 062 — Stop en el loop local: el AbortSignal del host debe cortar la
 * llamada al modelo y publicar streamAborted.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');

const vscodeStub = {
    workspace: {
        isTrusted: true,
        workspaceFolders: undefined,
        getConfiguration: () => ({
            get: (key, fallback) => (key === 'maxToolRounds' ? 24 : fallback)
        })
    },
    window: {
        createStatusBarItem: () => ({ show() {}, dispose() {}, text: '', tooltip: '' }),
        showErrorMessage() {},
        showInformationMessage() {}
    },
    StatusBarAlignment: { Right: 1 },
    ThemeColor: class {},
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
const { agentLoopOllama } = require(path.join(__dirname, '..', 'out', 'adapters', 'agentLoop.js'));
Module._load = originalLoad;

test('wave 062: abortar el controlador corta el loop local y avisa streamAborted', async () => {
    const messages = [];
    const controller = new AbortController();
    const ctx = {
        view: { webview: { postMessage: (message) => messages.push(message) } },
        agentState: { lastModel: '', lastOllamaUrl: '', lastBotResponse: '' },
        tabHistory: new Map(),
        streamChat: () =>
            new Promise((_resolve, reject) => {
                controller.signal.addEventListener(
                    'abort',
                    () => {
                        const err = new Error('Aborted');
                        err.name = 'AbortError';
                        reject(err);
                    },
                    { once: true }
                );
            }),
        maybeAutoTriggerDiff: async () => {},
        handlePrompt: async () => {},
        clearAbort: () => {},
        getAbort: () => controller,
        firstEnabledModel: () => '',
        getOverrides: () => undefined
    };

    const pending = agentLoopOllama(
        ctx,
        'sistema',
        'usuario',
        'local:test',
        'http://127.0.0.1:11434',
        'prompt',
        undefined,
        false,
        'tab-1'
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();
    await pending;

    assert.ok(
        messages.some((m) => m.type === 'streamAborted' && m.tabId === 'tab-1'),
        'debe publicar streamAborted'
    );
});
