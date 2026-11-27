/**
 * Wave 100 — tool `check` en el webview: dispatch y feedback al modelo.
 * El ciclo de corrección depende de que (a) el modelo pueda pedir el chequeo,
 * (b) el resultado REAL vuelva como feedback y (c) un fallo pida corregir.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const posted = [];
const recorded = [];
const messagesDiv = {
    children: [],
    scrollTop: 0,
    scrollHeight: 100,
    appendChild(el) {
        this.children.push(el);
    }
};
const makeElement = () => ({ className: '', style: {}, innerHTML: '', appendChild() {}, remove() {} });

const sandbox = {
    acquireVsCodeApi: () => ({ postMessage: (m) => posted.push(m) }),
    console,
    document: {
        getElementById: (id) => (id === 'messages' ? messagesDiv : null),
        createElement: () => makeElement()
    },
    setTimeout: (fn) => 0,
    clearTimeout() {},
    _readFileTimer: null,
    _toolContextTokens: 16000,
    _lastUserPrompt: 'corregí el test',
    _subTabs: [],
    _activeTabId: 'tab-1',
    _autoCheckAfterWrite: false,
    recordToolResult: (label, content) => recorded.push({ label, content }),
    flushToolBatch: () => {}
};
vm.createContext(sandbox);
for (const file of [
    'chatUtils.js',
    'chatToolParser.js',
    'chatToolApproval.js',
    'chatWebTools.js',
    'chatTools.js',
    'chatCheck.js',
    'chatToolResults.js'
]) {
    vm.runInContext(fs.readFileSync(path.join(root, 'media', file), 'utf8'), sandbox);
}

test('wave 100: la tool check envía el path al host', () => {
    posted.length = 0;
    sandbox.dispatchToolCalls([{ action: 'check', path: 'stats.mjs' }]);
    const msg = posted.find((m) => m.type === 'toolCheck');
    assert.ok(msg, 'debe postear toolCheck');
    assert.equal(msg.path, 'stats.mjs');
});

test('wave 100: check repetido NO lo bloquea el guard anti-repetición', () => {
    posted.length = 0;
    sandbox._turnToolCalls = [];
    sandbox.dispatchToolCalls([{ action: 'check', path: 'stats.mjs' }]);
    sandbox.dispatchToolCalls([{ action: 'check', path: 'stats.mjs' }]);
    const calls = posted.filter((m) => m.type === 'toolCheck');
    assert.equal(calls.length, 2, 'corregir→re-chequear es parte del ciclo');
});

test('wave 100: un chequeo fallido vuelve al modelo con la orden de corregir', () => {
    recorded.length = 0;
    sandbox.handleToolResultMessage({
        type: 'toolCheckResult',
        id: 1,
        ok: false,
        label: 'node --test',
        targetPath: 'stats.mjs',
        output: 'AssertionError: 12 !== 3'
    });
    assert.equal(recorded.length, 1);
    assert.match(recorded[0].label, /check node --test/);
    assert.match(recorded[0].content, /ERROR: el chequeo falló/);
    assert.match(recorded[0].content, /AssertionError: 12 !== 3/);
    assert.match(recorded[0].content, /Corregí el código/);
});

test('wave 100: un chequeo OK también vuelve al modelo (puede cerrar el turno)', () => {
    recorded.length = 0;
    sandbox.handleToolResultMessage({
        type: 'toolCheckResult',
        id: 2,
        ok: true,
        label: 'node --check stats.mjs',
        output: ''
    });
    assert.equal(recorded.length, 1);
    assert.match(recorded[0].content, /^OK: el chequeo pasó/);
});

test('wave 100: autoCheckAfterWrite sólo dispara con la setting y escritura ok', () => {
    // Setting off (default): no se chequea.
    posted.length = 0;
    sandbox._autoCheckAfterWrite = false;
    sandbox.handleToolResultMessage({ type: 'toolWriteFileResult', success: true, path: 'a.mjs' });
    assert.equal(posted.filter((m) => m.type === 'toolCheck').length, 0);

    // Setting on: se dispara con el archivo escrito.
    posted.length = 0;
    sandbox._autoCheckAfterWrite = true;
    sandbox.handleToolResultMessage({ type: 'toolWriteFileResult', success: true, path: 'a.mjs' });
    const check = posted.find((m) => m.type === 'toolCheck');
    assert.ok(check, 'debe auto-chequear');
    assert.equal(check.path, 'a.mjs');

    // Error de escritura: no se chequea.
    posted.length = 0;
    sandbox.handleToolResultMessage({ type: 'toolWriteFileResult', success: false, path: 'a.mjs' });
    assert.equal(posted.filter((m) => m.type === 'toolCheck').length, 0);
});

test('wave 104: los diagnósticos del editor se muestran como links', () => {
    messagesDiv.children.length = 0;
    sandbox.handleToolResultMessage({
        type: 'toolCheckResult',
        id: 3,
        ok: false,
        label: 'diagnósticos stats.mjs',
        source: 'diagnostics',
        diagnostics: [
            {
                file: 'stats.mjs',
                line: 5,
                column: 12,
                severity: 'error',
                message: "Cannot find name 'x'"
            }
        ],
        output: '1 error(es) · 0 warning(s) del editor'
    });
    const last = messagesDiv.children[messagesDiv.children.length - 1];
    assert.match(String(last.innerHTML), /diag-link/);
    assert.match(String(last.innerHTML), /data-diag-line="5"/);
    assert.match(String(last.innerHTML), /data-diag-col="12"/);
});
