/**
 * Wave 134 — tool calls nativas (`delta.tool_calls`) en el stream remoto.
 *
 * Síntoma (log de auditoría 2026-12-18): con glm-5.3-flash vía OpenCode y con
 * nemotron-3-ultra-550b por NIM, el turno cerraba con finish=stop sin
 * ejecutar nada: reply=" " o sólo la narración ("Let me start by listing the
 * root directory."). El transporte descartaba el canal nativo de function
 * calling: parseChatSseData devolvía {} ante un chunk con delta.tool_calls.
 *
 * Antes del fix este archivo falla en el test 1 (el delta sale vacío) y en el
 * E2E (el historial guarda sólo la narración, sin tool call).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const Module = require('node:module');

const out = (p) => require(path.join(__dirname, '..', 'out', ...p.split('/')));
const native = out('core/nativeToolCalls.js');
const transport = out('core/chatTransport.js');
const { extractToolCalls } = out('core/toolCalls.js');

const sse = (obj) => `data: ${JSON.stringify(obj)}\n\n`;

const REASONING = 'The user wants me to analyze the project.';

// Transcripción del canal nativo tal como lo emite un servidor OpenAI-compat:
// el nombre llega una vez, los argumentos en pedazos, y el cierre puede venir
// en el mismo chunk que el último fragmento.
const NATIVE_STREAM =
    sse({ choices: [{ delta: { reasoning_content: REASONING } }] }) +
    sse({ choices: [{ delta: { content: 'Let me list the root directory.' } }] }) +
    sse({
        choices: [
            {
                delta: {
                    tool_calls: [
                        { index: 0, id: 'call_1', type: 'function', function: { name: 'list_dir', arguments: '' } }
                    ]
                }
            }
        ]
    }) +
    sse({
        choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"path":' } }] } }]
    }) +
    sse({
        choices: [
            {
                delta: { tool_calls: [{ index: 0, function: { arguments: ' "."}' } }] },
                finish_reason: 'tool_calls'
            }
        ]
    }) +
    'data: [DONE]\n\n';

test('parseChatSseData: delta.tool_calls viaja en delta.toolCalls (antes se descartaba)', () => {
    const chunk = transport.parseChatSseData(
        'openai',
        JSON.stringify({
            choices: [
                {
                    delta: {
                        tool_calls: [
                            { index: 0, id: 'call_1', function: { name: 'list_dir', arguments: '{"path":' } }
                        ]
                    },
                    finish_reason: null
                }
            ]
        })
    );
    assert.deepEqual(chunk.toolCalls, [{ index: 0, id: 'call_1', name: 'list_dir', args: '{"path":' }]);
    assert.equal(chunk.content, undefined);
});

test('parseChatSseData: sin tool_calls el delta no gana la clave (shape-tests sin drift)', () => {
    const delta = transport.parseChatSseData('openai', JSON.stringify({ choices: [{ delta: { content: 'hola' } }] }));
    assert.equal(delta.content, 'hola');
    assert.ok(!('toolCalls' in delta), 'la clave toolCalls sólo viaja si el proveedor mandó algo');
    assert.deepEqual(transport.parseChatSseData('openai', JSON.stringify({ choices: [{ delta: {} }] })), {
        content: undefined,
        reasoning: undefined
    });
});

test('acumulador: fragmentos por index → una llamada con argumentos válidos', () => {
    const acc = native.createNativeToolCallAccumulator();
    for (const line of NATIVE_STREAM.split('\n')) {
        if (!line.startsWith('data:') || line.includes('[DONE]')) continue;
        const delta = transport.parseChatSseData('openai', line.slice(5).trim());
        if (delta.toolCalls) acc.push(delta.toolCalls);
    }
    assert.equal(acc.count, 1);
    assert.deepEqual(acc.calls(), [{ id: 'call_1', name: 'list_dir', args: { path: '.' } }]);
});

test('acumulador: dos índices se mantienen separados y el nombre repetido no se duplica', () => {
    const acc = native.createNativeToolCallAccumulator();
    acc.push(native.nativeToolCallFragments([{ index: 0, function: { name: 'read_file', arguments: '{"pa' } }]));
    acc.push(native.nativeToolCallFragments([{ index: 1, function: { name: 'glob', arguments: '{"pattern":"src/**"}' } }]));
    acc.push(native.nativeToolCallFragments([{ index: 0, function: { name: 'read_file', arguments: 'th":"a.ts"}' } }]));
    assert.deepEqual(
        acc.calls().map((c) => c.name),
        ['read_file', 'glob']
    );
});

test('acumulador: argumentos que no son JSON de objeto se descartan (no se adivina el tool call)', () => {
    const acc = native.createNativeToolCallAccumulator();
    acc.push(native.nativeToolCallFragments([{ index: 0, function: { name: 'write_file', arguments: '{"path":"a.ts",' } }]));
    assert.equal(acc.count, 1, 'el fragmento se cuenta para el diagnóstico');
    assert.deepEqual(acc.calls(), [], 'pero no se emite un tool call incompleto');
});

test('acumulador: argumentos como objeto (gateway que ya los parseó) y sin argumentos', () => {
    const acc = native.createNativeToolCallAccumulator();
    acc.push(native.nativeToolCallFragments([{ index: 0, name: 'get_diagnostics' }]));
    acc.push(native.nativeToolCallFragments([{ index: 1, function: { name: 'search', arguments: { query: 'x' } } }]));
    assert.deepEqual(acc.calls(), [
        { id: undefined, name: 'get_diagnostics', args: {} },
        { id: undefined, name: 'search', args: { query: 'x' } }
    ]);
    assert.deepEqual(native.nativeToolCallFragments('no-array'), []);
    assert.deepEqual(native.nativeToolCallFragments([{ index: 0, function: {} }]), []);
});

test('paridad host/webview: el texto sintetizado es un tool call ejecutable en ambos parsers', () => {
    const text = native.synthesizeToolCallText([{ name: 'list_dir', args: { path: '.' } }]);
    assert.equal(text, '[TOOL_CALL] {"tool":"list_dir","args":{"path":"."}} [/END_TOOL]');

    const hostCalls = extractToolCalls(text);
    assert.equal(hostCalls.length, 1);
    assert.equal(hostCalls[0].action, 'list_dir');
    assert.equal(hostCalls[0].path, '.');

    const sandbox = {};
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'media', 'chatToolParser.js'), 'utf8'), sandbox);
    const web = vm.runInContext(`parseToolCalls(${JSON.stringify(text)})`, sandbox);
    assert.equal(web.toolCalls.length, 1);
    assert.equal(web.toolCalls[0].action, 'list_dir');
    assert.equal(web.toolCalls[0].path, '.');
    assert.equal(web.malformed, false);
});

// ── E2E del adapter remoto: el loop SSE real con un fetch falso ─────────────
const vscodeStub = {
    window: {
        createStatusBarItem: () => ({ show() {}, dispose() {}, text: '', tooltip: '' }),
        showErrorMessage() {},
        showInformationMessage() {}
    },
    workspace: {
        getConfiguration: () => ({ get: (_key, fallback) => fallback }),
        workspaceFolders: undefined,
        asRelativePath: (uri) => String((uri && uri.fsPath) || uri)
    },
    StatusBarAlignment: { Right: 1 },
    ThemeColor: class {},
    Uri: {
        file: (p) => ({ fsPath: p, scheme: 'file' }),
        joinPath: (...parts) => ({ fsPath: parts.join('/') })
    }
};
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === 'vscode') return vscodeStub;
    return originalLoad.apply(this, arguments);
};
const { streamFromRemoteApi } = require(path.join(__dirname, '..', 'out', 'adapters', 'stream', 'remote.js'));
const { setAppLogSink } = require(path.join(__dirname, '..', 'out', 'core', 'appLog.js'));
Module._load = originalLoad;

const encoder = new TextEncoder();
const originalFetch = global.fetch;
test.after(() => {
    global.fetch = originalFetch;
    setAppLogSink(null);
});

test('E2E: el turno con tool calls nativas deja de terminar "mudo": la tool entra al historial', async () => {
    const messages = [];
    const saves = [];
    const logLines = [];
    setAppLogSink((line) => logLines.push(line));
    const ctx = {
        view: { webview: { postMessage: (message) => messages.push(message) } },
        abortController: new AbortController(),
        lastBotResponse: { text: '' },
        overrides: {},
        clearAbort() {},
        connectionTag: 'opencode-go',
        historyKey: 'tab-1::glm::opencode-go',
        getTabHistory: () => [],
        saveTabHistory: (key, user, assistant) => saves.push({ key, user, assistant }),
        maybeAutoTriggerDiff: async () => {}
    };

    global.fetch = async () => ({
        ok: true,
        status: 200,
        headers: { get: () => null },
        text: async () => '',
        body: new ReadableStream({
            start(controller) {
                controller.enqueue(encoder.encode(NATIVE_STREAM));
                controller.close();
            }
        })
    });

    await streamFromRemoteApi(ctx, 'https://opencode.ai/zen/go/v1', 'k', 'glm-5.3-flash', 'analiza el proyecto');

    // El bloque sintetizado llega al webview como texto visible, en su propia línea.
    const expected =
        'Let me list the root directory.\n[TOOL_CALL] {"tool":"list_dir","args":{"path":"."}} [/END_TOOL]';
    assert.equal(ctx.lastBotResponse.text, expected);
    assert.ok(
        messages.some((m) => m.type === 'streamToken' && String(m.token).includes('[TOOL_CALL]')),
        'el webview recibe la tool call por el canal de tokens'
    );
    assert.ok(messages.some((m) => m.type === 'streamComplete'));
    assert.equal(saves.length, 1);
    assert.equal(saves[0].assistant, expected, 'el historial conserva la llamada: el modelo relee lo que pidió');

    // La auditoría ahora explica el turno: razonó, trajo una tool nativa y cerró.
    const endLine = logLines.find((l) => l.includes('stream end (glm-5.3-flash)'));
    assert.ok(endLine, 'la línea de cierre existe');
    assert.match(endLine, /finish=tool_calls/);
    assert.match(endLine, /tools=yes/);
    assert.match(endLine, new RegExp(`think=${REASONING.length}`));
    assert.match(endLine, /native=1/);
});

test('E2E: un stream de sólo tool calls nativas no se reporta como flujo vacío', async () => {
    const messages = [];
    const saves = [];
    const ctx = {
        view: { webview: { postMessage: (message) => messages.push(message) } },
        abortController: new AbortController(),
        lastBotResponse: { text: '' },
        overrides: {},
        clearAbort() {},
        connectionTag: 'nvidia',
        getTabHistory: () => [],
        saveTabHistory: (key, user, assistant) => saves.push({ key, user, assistant }),
        maybeAutoTriggerDiff: async () => {}
    };
    global.fetch = async () => ({
        ok: true,
        status: 200,
        headers: { get: () => null },
        text: async () => '',
        body: new ReadableStream({
            start(controller) {
                controller.enqueue(
                    encoder.encode(
                        sse({
                            choices: [
                                {
                                    delta: {
                                        tool_calls: [{ index: 0, function: { name: 'glob', arguments: '{"pattern":"**/*.py"}' } }]
                                    },
                                    finish_reason: 'stop'
                                }
                            ]
                        }) + 'data: [DONE]\n\n'
                    )
                );
                controller.close();
            }
        })
    });

    await streamFromRemoteApi(ctx, 'https://integrate.api.nvidia.com/v1', 'k', 'nvidia/x', 'lista los scripts');

    assert.equal(saves.length, 1, 'el turno cierra con historial, no con el error de flujo vacío');
    assert.equal(saves[0].assistant, '[TOOL_CALL] {"tool":"glob","args":{"pattern":"**/*.py"}} [/END_TOOL]');
    assert.ok(!messages.some((m) => m.type === 'streamError'));
});
