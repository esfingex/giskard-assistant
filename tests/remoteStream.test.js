/**
 * Wave 053 — streaming remoto: cancelación del reader, watchdog de
 * inactividad y clave de historial estable en el abort.
 *
 * Carga el adapter compilado con un stub de `vscode` y un `fetch` falso:
 * se ejercita el loop SSE real, no una copia.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');

const vscodeStub = {
    window: {
        createStatusBarItem: () => ({
            show() {},
            dispose() {},
            text: '',
            tooltip: ''
        }),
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
Module._load = originalLoad;

const encoder = new TextEncoder();
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, timeout = 3000) {
    const started = Date.now();
    while (!check()) {
        if (Date.now() - started > timeout) throw new Error('timeout esperando condición');
        await wait(10);
    }
}

/**
 * Stream SSE controlado: `firstChunk` se entrega en el primer `pull`.
 * Con `stall` el segundo `pull` nunca resuelve (proveedor mudo).
 */
function makeStream({ firstChunk, stall, tracker, onController }) {
    let first = true;
    return new ReadableStream({
        start(controller) {
            onController?.(controller);
        },
        pull(controller) {
            if (first) {
                first = false;
                controller.enqueue(encoder.encode(firstChunk));
                return;
            }
            if (stall) return new Promise(() => {});
            controller.close();
        },
        cancel() {
            tracker.canceled = true;
        }
    });
}

function makeCtx(messages, saves, extra = {}) {
    return {
        view: { webview: { postMessage: (message) => messages.push(message) } },
        abortController: new AbortController(),
        lastBotResponse: { text: '' },
        overrides: {},
        clearAbort() {},
        connectionTag: 'openai',
        historyKey: 'tab-1::modelo-x::openai',
        getTabHistory: () => [],
        saveTabHistory: (key, user, assistant) => saves.push({ key, user, assistant }),
        maybeAutoTriggerDiff: async () => {},
        ...extra
    };
}

function fakeResponse(stream) {
    return {
        ok: true,
        status: 200,
        body: stream,
        headers: { get: () => null },
        text: async () => ''
    };
}

function abortableFetch(stream, sink) {
    return async (_url, init) => {
        init.signal.addEventListener('abort', () => {
            const error = new Error('Aborted');
            error.name = 'AbortError';
            sink.error(error);
        });
        return fakeResponse(stream);
    };
}

const originalFetch = global.fetch;
test.after(() => {
    global.fetch = originalFetch;
});

test('wave 053: [DONE] libera el reader y guarda con historyKey', async () => {
    const messages = [];
    const saves = [];
    const tracker = { canceled: false };
    const ctx = makeCtx(messages, saves);

    // El stream sigue abierto después de [DONE]: si no se cancela, queda vivo.
    global.fetch = async () =>
        fakeResponse(
            makeStream({
                firstChunk: 'data: {"choices":[{"delta":{"content":"hola"}}]}\n\ndata: [DONE]\n\n',
                stall: true,
                tracker
            })
        );

    await streamFromRemoteApi(ctx, 'http://localhost:1234/v1', 'k', 'gpt-4o-mini', 'di hola');

    assert.equal(tracker.canceled, true, 'reader.cancel() debe ejecutarse al cerrar el stream');
    assert.equal(ctx.lastBotResponse.text, 'hola');
    assert.equal(saves.length, 1);
    assert.equal(saves[0].key, 'tab-1::modelo-x::openai', 'no debe caer a tabId pelado');
    assert.ok(messages.some((m) => m.type === 'streamComplete'));
});

test('wave 053: abort del usuario conserva parcial en la MISMA clave aislada', async () => {
    const messages = [];
    const saves = [];
    const tracker = { canceled: false };
    let controller;
    const ctx = makeCtx(messages, saves);

    global.fetch = abortableFetch(
        makeStream({
            firstChunk: 'data: {"choices":[{"delta":{"content":"parcial"}}]}\n\n',
            stall: true,
            tracker,
            onController: (c) => (controller = c)
        }),
        { error: (e) => controller.error(e) }
    );

    const pending = streamFromRemoteApi(ctx, 'http://localhost:1234/v1', 'k', 'gpt-4o-mini', 'di hola');
    await waitFor(() => messages.some((m) => m.type === 'streamToken'));
    ctx.abortController.abort();
    await pending;

    assert.ok(messages.some((m) => m.type === 'streamAborted'));
    assert.equal(saves.length, 1);
    assert.equal(
        saves[0].key,
        'tab-1::modelo-x::openai',
        'el abort no debe escribir en el hilo compartido por pestaña'
    );
    assert.equal(saves[0].assistant, 'parcial');
});

test('wave 053: watchdog de inactividad corta un stream mudo sin guardar basura', async () => {
    const messages = [];
    const saves = [];
    const tracker = { canceled: false };
    let controller;
    const ctx = makeCtx(messages, saves, { idleTimeoutMs: 60 });

    global.fetch = abortableFetch(
        makeStream({
            firstChunk: 'data: {"choices":[{"delta":{"content":"parcial"}}]}\n\n',
            stall: true,
            tracker,
            onController: (c) => (controller = c)
        }),
        { error: (e) => controller.error(e) }
    );

    await streamFromRemoteApi(ctx, 'http://localhost:1234/v1', 'k', 'gpt-4o-mini', 'di hola');

    const error = messages.find((m) => m.type === 'streamError');
    assert.ok(error, 'debe reportar el estancamiento');
    assert.match(String(error.error), /dejó de enviar datos/);
    assert.equal(saves.length, 0, 'un stream estancado no persiste historial');
});

test('wave 062: abort cancela el reader aunque el proveedor ignore el signal', async () => {
    const messages = [];
    const saves = [];
    const tracker = { canceled: false };
    const ctx = makeCtx(messages, saves);

    // El stream NO escucha el AbortSignal: solo responde a reader.cancel().
    global.fetch = async () =>
        fakeResponse(
            makeStream({
                firstChunk: 'data: {"choices":[{"delta":{"content":"parcial"}}]}\n\n',
                stall: true,
                tracker
            })
        );

    const pending = streamFromRemoteApi(ctx, 'http://localhost:1234/v1', 'k', 'gpt-4o-mini', 'di hola');
    await waitFor(() => messages.some((m) => m.type === 'streamToken'));
    ctx.abortController.abort();
    let timer;
    const timeout = new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('el abort no cortó el stream')), 2000);
    });
    try {
        await Promise.race([pending, timeout]);
    } finally {
        clearTimeout(timer);
    }

    assert.equal(tracker.canceled, true, 'reader.cancel() debe desbloquear el read pendiente');
    assert.ok(messages.some((m) => m.type === 'streamAborted'));
    assert.equal(saves[0].key, 'tab-1::modelo-x::openai');
    assert.equal(saves[0].assistant, 'parcial');
});

test('wave 109b: el chunk final con content + finish_reason no pierde el content', async () => {
    const messages = [];
    const saves = [];
    const tracker = { canceled: false };
    const ctx = makeCtx(messages, saves);

    // Forma real de NVIDIA NIM: el último chunk trae el resto del texto Y
    // finish_reason. El handler cortaba en `finish` y descartaba ese content,
    // dejando la tool call truncada a mitad de string (visto en vivo).
    const part1 =
        '<tool_call>{"action": "read_file", "path": ".planning/waves/wave_109_PLAN_workspace_skills_injection';
    const part2 = '.md"}';
    const sse =
        `data: ${JSON.stringify({ choices: [{ delta: { content: part1 } }] })}\n\n` +
        `data: ${JSON.stringify({ choices: [{ delta: { content: part2 }, finish_reason: 'stop' }] })}\n\n` +
        'data: [DONE]\n\n';

    global.fetch = async () => fakeResponse(makeStream({ firstChunk: sse, tracker }));

    await streamFromRemoteApi(ctx, 'http://localhost:1234/v1', 'k', 'gpt-4o-mini', 'leé el plan');

    assert.equal(ctx.lastBotResponse.text, part1 + part2, 'el chunk final no puede perderse');
    assert.equal(saves[0].assistant, part1 + part2);
    assert.ok(
        messages.some((m) => m.type === 'streamToken' && m.token === part2),
        'el texto del chunk final debe llegar al webview'
    );
});
