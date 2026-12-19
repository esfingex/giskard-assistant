/**
 * Wave 134 — reintento acotado ante un tool call mal formado (webview).
 *
 * El modelo contesta con una sopa de tags que ningún parser entiende. Antes
 * quedaba pegada en el chat como "respuesta final" y el turno moría. Ahora:
 * una re-pedida automática con el formato exacto; a la segunda, aviso claro.
 * node:test + vm: mismos stubs de DOM que agentLoopGuard.test.js.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');

const promptStub = { value: '' };
const sandbox = {
    acquireVsCodeApi: () => ({ postMessage: () => {} }),
    console,
    document: { getElementById: (id) => (id === 'prompt' ? promptStub : null) },
    window: { addEventListener: () => {} },
    setTimeout: (fn) => fn() // ejecuta el re-envío síncrono
};
vm.createContext(sandbox);

// Orden real de carga (htmlShell): chatUtils -> chatState -> chatToolFollowUp
// -> chatMessages -> … -> chatStreamHandlers.
for (const file of ['chatUtils.js', 'chatState.js', 'chatToolFollowUp.js', 'chatMessages.js', 'chatToolParser.js', 'chatStreamHandlers.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'media', file), 'utf8'), sandbox);
}

// Stubs de entorno: send/setGenerationState viven en chatView.js y
// stripThinking en chatMarkdown.js (no cargados acá).
vm.runInContext(
    `
    var _sendCalls = [];
    send = function (auto) {
        _sendCalls.push({ auto: !!auto, prompt: document.getElementById('prompt').value });
    };
    var _systemMsgs = [];
    appendSystemMessage = function (html, icon) { _systemMsgs.push({ html: html, icon: icon }); };
    var _dispatched = [];
    dispatchToolCalls = function (calls) { _dispatched.push(calls); };
    setGenerationState = function () {};
    updateTokenCounter = function () {};
    persistChatHistory = function () {};
    getActiveBotMsgDiv = function () { return null; };
    extractPlan = function () { return null; };
    stripThinking = function (t) { return String(t); };
    `,
    sandbox
);

const sendCalls = () => vm.runInContext('_sendCalls', sandbox);
const systemMsgs = () => vm.runInContext('_systemMsgs', sandbox);

function resetTurn() {
    vm.runInContext(
        `
        _malformedToolRetries = 0;
        _toolCallDepth = 0;
        _userStoppedGeneration = false;
        _sendCalls.length = 0;
        _systemMsgs.length = 0;
        _dispatched.length = 0;
        document.getElementById('prompt').value = '';
        `,
        sandbox
    );
}

function completeWith(rawText) {
    vm.runInContext(
        `_subTabs[0].rawText = ${JSON.stringify(rawText)};` +
            `handleStreamControlMessage({ type: 'streamComplete', model: 'nemotron-3.5-super-vl', tabId: _activeTabId });`,
        sandbox
    );
}

// Transcripción literal del log de auditoría 2026-12-18 20:25:44.
const SOUP =
    '<arg_value>[]</arg_value><arg_key>tool</arg_key><arg_value>listar el directorio raíz del proyecto</arg_value>' +
    '<arg_value>{"path": "."}</arg_value><arg_key>name</arg_key><arg_type>list_dir</arg_type> </tool_call>';

test('sopa de tags → UNA re-pedida automática con el formato exacto y aviso de reintento', () => {
    resetTurn();
    completeWith(SOUP);

    assert.equal(sendCalls().length, 1, 'se re-envía una vez');
    assert.equal(sendCalls()[0].auto, true, 'como follow-up: conserva la pregunta original del turno');
    assert.ok(sendCalls()[0].prompt.includes('tool call mal formado'), 'el modelo sabe qué falló');
    assert.ok(
        sendCalls()[0].prompt.includes('[TOOL_CALL]{"tool":"<nombre>","args":{<argumentos JSON>}}[/END_TOOL]'),
        'la re-pedida enseña la estructura literal'
    );
    assert.equal(systemMsgs().length, 1);
    assert.ok(String(systemMsgs()[0].html).includes('Reintento'), 'el operador ve que hubo un reintento');
    assert.equal(systemMsgs()[0].icon, '🔧');
    assert.equal(vm.runInContext('_malformedToolRetries', sandbox), 1);
});

test('la segunda sopa del mismo turno NO se re-envía: aviso final (anti-loop)', () => {
    resetTurn();
    completeWith(SOUP);
    completeWith(SOUP);

    assert.equal(sendCalls().length, 1, 'sólo la primera sopa re-envía');
    assert.equal(systemMsgs().length, 2);
    assert.ok(String(systemMsgs()[1].html).includes('dos veces'), 'el aviso final explica el doble fallo');
    assert.equal(systemMsgs()[1].icon, '⚠️');
    assert.equal(vm.runInContext('_dispatched.length', sandbox), 0, 'la sopa nunca se despacha como tool');
});

test('una respuesta normal no dispara nada', () => {
    resetTurn();
    completeWith('El proyecto tiene tres módulos principales: config, dashboard y cli.');

    assert.equal(sendCalls().length, 0);
    assert.equal(systemMsgs().length, 0);
});

test('una tool call bien formada sigue el camino normal: se despacha, no se re-pide', () => {
    resetTurn();
    completeWith('Voy a listar el directorio.\n[TOOL_CALL] {"tool":"list_dir","args":{"path":"."}} [/END_TOOL]');

    assert.equal(sendCalls().length, 0);
    assert.equal(systemMsgs().length, 0);
    assert.equal(vm.runInContext('_dispatched.length', sandbox), 1);
});

test('si el modelo se corrige en la re-pedida, la tool se despacha y no hay aviso final', () => {
    resetTurn();
    completeWith(SOUP);
    completeWith('[TOOL_CALL] {"tool":"list_dir","args":{"path":"."}} [/END_TOOL]');

    assert.equal(sendCalls().length, 1);
    assert.equal(systemMsgs().length, 1, 'sólo el aviso del reintento');
    assert.equal(vm.runInContext('_dispatched.length', sandbox), 1);
});

test('con la generación ya detenida por el usuario no se re-envía', () => {
    resetTurn();
    vm.runInContext('_userStoppedGeneration = true;', sandbox);
    completeWith(SOUP);

    assert.equal(sendCalls().length, 0);
    assert.equal(systemMsgs().length, 0);
});

test('el presupuesto de reintentos es por turno: un turno nuevo vuelve a tener un reintento', () => {
    resetTurn();
    completeWith(SOUP);
    completeWith(SOUP);
    assert.equal(sendCalls().length, 1);

    // send(false) (chatView.js) resetea el contador en cada envío real del usuario.
    const chatViewSrc = fs.readFileSync(path.join(root, 'media', 'chatView.js'), 'utf8');
    assert.match(chatViewSrc, /if \(!isAutoFollowUp\) \{[^}]*_malformedToolRetries = 0;/s);
    vm.runInContext('_malformedToolRetries = 0; _sendCalls.length = 0;', sandbox);
    completeWith(SOUP);
    assert.equal(sendCalls().length, 1, 'el turno nuevo re-pide una vez');
});
