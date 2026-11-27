/**
 * Wave 028 — el ciclo de decisión de tools con efecto deja rastro y
 * feedback: la tarjeta de aprobación avisa su timeout, y rechazo/timeout
 * re-inyectan al modelo el error (deja de asumir que escribió el archivo).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');

function makeElement() {
    return {
        className: '',
        style: {},
        innerHTML: '',
        textContent: '',
        title: '',
        children: [],
        appendChild(child) {
            this.children.push(child);
        },
        remove() {}
    };
}

const posted = [];
const feedback = [];

function sandboxFor() {
    const messagesDiv = {
        children: [],
        scrollTop: 0,
        scrollHeight: 100,
        appendChild(el) {
            this.children.push(el);
            return el;
        }
    };
    const sandbox = {
        acquireVsCodeApi: () => ({ postMessage: (msg) => posted.push(msg) }),
        console,
        // Los timers del webview no bloquean el runner: handles falsos
        // PERO contabilizados (_timersRef) para poder asertar qué se armó.
        setTimeout: (fn, ms) => {
            sandbox._timersRef.push({ fn, ms, fired: false });
            return sandbox._timersRef.length;
        },
        clearTimeout: () => {},
        document: {
            getElementById: (id) => (id === 'messages' ? messagesDiv : null),
            createElement: () => makeElement()
        },
        records: messagesDiv.children
    };
    sandbox._timersRef = [];
    vm.createContext(sandbox);
    // Valores que en runtime define chatState.js (cargado después).
    sandbox._toolPermissionMode = 'ask';
    // queueToolFeedback vive en chatToolResults.js (cargado después en el
    // real); acá va el fake para ver qué llega al modelo.
    sandbox.queueToolFeedback = (label, content) => feedback.push({ label, content });
    for (const file of [
        'chatUtils.js',
        'chatToolParser.js',
        'chatToolApproval.js',
        'chatWebTools.js',
        'chatTools.js'
    ]) {
        vm.runInContext(fs.readFileSync(path.join(root, 'media', file), 'utf8'), sandbox);
    }
    return { sandbox, records: sandbox.records };
}

const writeCall = [{ action: 'write_file', path: 'src/nuvo.ts', content: 'export const x = 1;' }];

test('wave 064: alias write/create_file abre la tarjeta de escritura', () => {
    const { sandbox, records } = sandboxFor();
    vm.runInContext(
        'dispatchToolCalls(' +
            JSON.stringify([{ tool: 'write', args: { path: 'src/nuevo.py', content: 'print(1)' } }]) +
            ')',
        sandbox
    );
    const card = records[records.length - 1];
    assert.match(String(card.className), /giskard-card/);
    assert.match(String(card.innerHTML), /Aprobación requerida/);
    assert.match(String(card.innerHTML), /nuevo\.py/);
});

test('write_file en modo gate: tarjeta visible; timeout según setting (default 0 = sin límite)', () => {
    const { sandbox, records } = sandboxFor();
    sandbox._timersRef = [];
    vm.runInContext('dispatchToolCalls(' + JSON.stringify(writeCall) + ')', sandbox);
    const card = records[records.length - 1];
    assert.match(String(card.className), /giskard-card/, 'la tarjeta es una giskard-card');
    assert.match(String(card.innerHTML), /Aprobación requerida/, 'título visible');
    assert.match(
        String(card.innerHTML),
        /sin límite de tiempo/,
        'default (0) = espera indefinida (wave 043)'
    );
    assert.equal(sandbox._timersRef.filter((t) => t.ms === 60000).length, 0, 'sin timer de auto-descarte');
    assert.match(String(card.innerHTML), /nuvo\.ts/, 'muestra el path pedido');
});

test('wave 043: con toolApprovalTimeout=60 la tarjeta programa el auto-descarte y lo declara', () => {
    const { sandbox, records } = sandboxFor();
    sandbox._timersRef = [];
    vm.runInContext('_toolApprovalTimeout = 60', sandbox);
    vm.runInContext('dispatchToolCalls(' + JSON.stringify(writeCall) + ')', sandbox);
    const card = records[records.length - 1];
    assert.match(String(card.innerHTML), /descarta en 60 segundos/, 'el timeout configurado es visible');
    assert.equal(sandbox._timersRef.filter((t) => t.ms === 60000).length, 1, 'auto-descarte programado');
});

test('aprobar: escribe vía toolWriteFile y no inyecta feedback de error', () => {
    feedback.length = 0;
    posted.length = 0;
    const { sandbox, records } = sandboxFor();
    vm.runInContext('dispatchToolCalls(' + JSON.stringify(writeCall) + ')', sandbox);
    const card = records[records.length - 1];
    const actions = card.children[card.children.length - 1];
    const approve = actions.children.find((b) => b.textContent === 'Aprobar');
    assert.ok(approve && approve.onclick, 'botón Aprobar cableado');
    approve.onclick();

    assert.equal(posted.filter((m) => m.type === 'toolWriteFile').length, 1, 'la escritura sale al host');
    assert.deepStrictEqual(feedback, [], 'aprobado = sin feedback de error al modelo');
});

test('descartar: la petición NO viaja y el modelo recibe el feedback del rechazo', () => {
    feedback.length = 0;
    posted.length = 0;
    const { sandbox, records } = sandboxFor();
    vm.runInContext('dispatchToolCalls(' + JSON.stringify(writeCall) + ')', sandbox);
    const card = records[records.length - 1];
    const actions = card.children[card.children.length - 1];
    const deny = actions.children.find((b) => b.textContent === 'Descartar');
    deny.onclick();

    assert.equal(posted.filter((m) => m.type === 'toolWriteFile').length, 0, 'fail-closed: nada sale');
    assert.equal(feedback.length, 1, 'el rechazo re-inyecta al modelo');
    assert.equal(feedback[0].label, 'write_file src/nuvo.ts');
    assert.match(feedback[0].content, /NO fue escrito/);
    assert.match(feedback[0].content, /continúa/, 'el modelo sabe qué hacer con el rechazo');
});

test('exec con gate: el descarte también deja su feedback para el modelo', () => {
    feedback.length = 0;
    posted.length = 0;
    const { sandbox, records } = sandboxFor();
    vm.runInContext(
        'dispatchToolCalls(' + JSON.stringify([{ action: 'exec', command: 'npm', args: ['test'] }]) + ')',
        sandbox
    );
    const card = records[records.length - 1];
    const actions = card.children[card.children.length - 1];
    const deny = actions.children.find((b) => b.textContent === 'Descartar');
    deny.onclick();

    assert.equal(posted.filter((m) => m.type === 'toolExec').length, 0, 'el comando no corrió');
    assert.equal(feedback.length, 1);
    assert.equal(feedback[0].label, 'exec npm');
    assert.match(feedback[0].content, /El comando NO corrió/);
});
