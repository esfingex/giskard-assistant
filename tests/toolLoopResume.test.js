/**
 * Wave 070 — el loop de tools se cortaba al enviar con el botón Send.
 *
 * Causa real (vista en la ventana de VS Code, no en un test):
 *   `sendBtn.addEventListener('click', send)` pasaba el MouseEvent como
 *   `isAutoFollowUp`. Al ser truthy, `send()` no guardaba `_lastUserPrompt`,
 *   así que `flushToolBatch` descartaba el resultado de la tool en silencio y
 *   el chat quedaba pegado en "Listando ...". Enviando con Enter no pasaba.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');

test('wave 070: el click en Send no se pasa a send() como isAutoFollowUp', () => {
    const src = fs.readFileSync(path.join(root, 'media/chatView.js'), 'utf8');
    assert.match(
        src,
        /sendBtn\.addEventListener\('click',\s*\(\)\s*=>\s*send\(\)\)/,
        'el handler debe invocar send() sin argumentos'
    );
    assert.doesNotMatch(
        src,
        /sendBtn\.addEventListener\('click',\s*send\)/,
        'pasar el handler desnudo convierte el evento en isAutoFollowUp'
    );
});

function makeSandbox() {
    const promptInput = { value: '', addEventListener() {} };
    const sandbox = {
        console,
        acquireVsCodeApi: () => ({ postMessage: () => {} }),
        document: {
            getElementById: (id) => (id === 'prompt' ? promptInput : null),
            createElement: () => ({
                style: {},
                classList: { add() {}, remove() {} },
                appendChild() {},
                querySelector: () => null
            }),
            addEventListener() {},
            body: { contains: () => true }
        },
        window: { addEventListener() {} },
        setTimeout: (fn) => {
            fn();
            return 0;
        },
        clearTimeout() {},
        _sendCalls: []
    };
    vm.createContext(sandbox);
    for (const file of ['chatUtils.js', 'chatState.js', 'chatToolFollowUp.js', 'chatMessages.js']) {
        vm.runInContext(fs.readFileSync(path.join(root, 'media', file), 'utf8'), sandbox);
    }
    vm.runInContext(
        `
        send = function (auto) { _sendCalls.push(auto === true); };
        _turnToolResults = [{ path: '. (listado)', content: '1 entradas' }];
        _readFilesBatch = [{ path: '. (listado)', content: '1 entradas' }];
        _maxToolRounds = 24;
        _toolContextTokens = 42649;
        _toolReinjectCount = 0;
        _userStoppedGeneration = false;
        _subTabs = [{ id: 'tab-1', isGenerating: false }];
        _activeTabId = 'tab-1';
        `,
        sandbox
    );
    return sandbox;
}

test('wave 070: sin pregunta original el batch no se descarta en silencio', () => {
    const sandbox = makeSandbox();
    vm.runInContext('_lastUserPrompt = ""', sandbox);
    vm.runInContext('flushToolBatch()', sandbox);
    assert.deepEqual(
        vm.runInContext('_sendCalls', sandbox),
        [true],
        'debe reanudar el turno aunque falte la pregunta, en vez de dejarlo muerto'
    );
    assert.equal(vm.runInContext('_readFilesBatch.length', sandbox), 0);
});

test('wave 070: si la pestaña genera, el flush se difiere y queda marcado', () => {
    const sandbox = makeSandbox();
    vm.runInContext('_lastUserPrompt = "lee el proyecto"', sandbox);
    vm.runInContext('_subTabs[0].isGenerating = true; flushToolBatch()', sandbox);
    assert.deepEqual(vm.runInContext('_sendCalls', sandbox), []);
    assert.equal(vm.runInContext('_toolBatchDeferred', sandbox), true);
    assert.equal(vm.runInContext('_readFilesBatch.length', sandbox), 1);

    // streamComplete limpia isGenerating y re-dispara el flush diferido
    vm.runInContext('_subTabs[0].isGenerating = false; flushToolBatch()', sandbox);
    assert.deepEqual(vm.runInContext('_sendCalls', sandbox), [true]);
});
