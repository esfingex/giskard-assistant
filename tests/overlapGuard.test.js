/**
 * Wave 069 — guard de concurrencia: un follow-up automático no debe abrir un
 * segundo stream mientras la pestaña activa sigue generando. Reproduce el
 * entremezclado de tokens visto en el rawText de NIM.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const promptInput = { value: '' };
const sandbox = {
    console,
    acquireVsCodeApi: () => ({ postMessage: () => {} }),
    document: {
        getElementById: (id) => (id === 'prompt' ? promptInput : null),
        createElement: () => ({ style: {}, classList: { add() {}, remove() {} }, appendChild() {} }),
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
    send = function (auto) { _sendCalls.push(auto); };
    _lastUserPrompt = 'lee el proyecto';
    _turnToolResults = [{ path: 'a.ts', content: 'x' }];
    _readFilesBatch = [{ path: 'a.ts', content: 'x' }];
    _maxToolRounds = 24;
    _toolContextTokens = 16000;
    _toolReinjectCount = 0;
    _userStoppedGeneration = false;
    _subTabs = [{ id: 'tab-1', isGenerating: true }];
    _activeTabId = 'tab-1';
    `,
    sandbox
);

test('wave 069: no re-prompt si la pestaña ya está generando', () => {
    vm.runInContext('flushToolBatch()', sandbox);
    assert.equal(vm.runInContext('_sendCalls.length', sandbox), 0);
    assert.equal(vm.runInContext('_readFilesBatch.length', sandbox), 1, 'el batch queda en cola');

    vm.runInContext('_subTabs[0].isGenerating = false; flushToolBatch()', sandbox);
    assert.deepEqual(vm.runInContext('_sendCalls', sandbox), [true]);
    assert.equal(vm.runInContext('_readFilesBatch.length', sandbox), 0);
});
