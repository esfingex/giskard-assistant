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
        // Los timers del webview (timeout de 60s de la tarjeta) no pueden
        // bloquear el runner de tests: handles falsos, nunca disparan.
        setTimeout: () => ({}),
        clearTimeout: () => {},
        document: {
            getElementById: (id) => (id === 'messages' ? messagesDiv : null),
            createElement: () => makeElement()
        },
        records: messagesDiv.children
    };
    vm.createContext(sandbox);
    // Valores que en runtime define chatState.js (cargado después).
    sandbox._toolPermissionMode = 'ask';
    // queueToolFeedback vive en chatToolResults.js (cargado después en el
    // real); acá va el fake para ver qué llega al modelo.
    sandbox.queueToolFeedback = (label, content) => feedback.push({ label, content });
    for (const file of ['chatUtils.js', 'chatTools.js']) {
        vm.runInContext(fs.readFileSync(path.join(root, 'media', file), 'utf8'), sandbox);
    }
    return { sandbox, records: sandbox.records };
}

const writeCall = [{ action: 'write_file', path: 'src/nuvo.ts', content: 'export const x = 1;' }];

test('write_file en modo gate: tarjeta visible con el timeout declarado', () => {
    const { sandbox, records } = sandboxFor();
    vm.runInContext('dispatchToolCalls(' + JSON.stringify(writeCall) + ')', sandbox);
    const card = records[records.length - 1];
    assert.match(String(card.className), /giskard-card/, 'la tarjeta es una giskard-card');
    assert.match(String(card.innerHTML), /Aprobación requerida/, 'título visible');
    assert.match(String(card.innerHTML), /descarta en 60 segundos/, 'el timeout de auto-descarte es visible');
    assert.match(String(card.innerHTML), /nuvo\.ts/, 'muestra el path pedido');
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
