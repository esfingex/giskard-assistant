/**
 * Wave 033 — edit_file en el dispatch del webview: alias normalizados
 * (edit/str_replace/edit_file), tarjeta de aprobación (fail-closed) y
 * el postMessage al host con oldText/newText; el rechazo re-inyecta
 * feedback al modelo (wave 028).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');

function makeElement(tag) {
    return {
        tagName: String(tag || 'div').toUpperCase(),
        className: '',
        style: {},
        innerHTML: '',
        textContent: '',
        children: [],
        appendChild(child) {
            this.children.push(child);
            return child;
        },
        remove() {}
    };
}

function sandboxFor() {
    const posted = [];
    const feedback = [];
    const records = [];
    const messagesDiv = {
        children: records,
        scrollTop: 0,
        scrollHeight: 100,
        appendChild(el) {
            records.push(el);
            return el;
        }
    };
    const sandbox = {
        console,
        acquireVsCodeApi: () => ({ postMessage: (msg) => posted.push(msg) }),
        setTimeout: () => ({}),
        clearTimeout: () => {},
        _toolPermissionMode: 'ask',
        queueToolFeedback: (label, content) => feedback.push({ label, content }),
        document: {
            getElementById: (id) => (id === 'messages' ? messagesDiv : null),
            createElement: (tag) => makeElement(tag)
        }
    };
    vm.createContext(sandbox);
    for (const file of [
        'chatUtils.js',
        'chatToolParser.js',
        'chatToolApproval.js',
        'chatWebTools.js',
        'chatTools.js'
    ]) {
        vm.runInContext(fs.readFileSync(path.join(root, 'media', file), 'utf8'), sandbox);
    }
    return { sandbox, posted, feedback, records };
}

const CALL = [
    {
        action: 'edit_file',
        path: 'src/extension.ts',
        old_text: "console.log('v4.2.0');",
        new_text: "console.log('v4.8.0');"
    }
];

test('alias: action edit normaliza a edit_file y cae en la tarjeta', () => {
    const { sandbox, records } = sandboxFor();
    sandbox.dispatchToolCalls([{ action: 'edit', path: 'src/a.ts', old_text: 'a', new_text: 'b' }]);
    const card = records[records.length - 1];
    assert.match(String(card.className), /giskard-card/);
    assert.match(String(card.innerHTML), /Editar archivo/);
    assert.match(String(card.innerHTML), /old_text →/, 'la tarjeta muestra el antes');
});

test('aprobar: el postMessage llega con oldText/newText al host', () => {
    const { sandbox, records, posted, feedback } = sandboxFor();
    sandbox.dispatchToolCalls(CALL);
    const card = records[records.length - 1];
    const approve = card.children[card.children.length - 1].children.find((b) => b.textContent === 'Aprobar');
    assert.ok(approve && approve.onclick);
    approve.onclick();

    const msg = posted.find((m) => m.type === 'toolEditFile');
    assert.ok(msg, 'la petición viaja al host');
    assert.equal(msg.path, 'src/extension.ts');
    assert.equal(msg.oldText, "console.log('v4.2.0');");
    assert.equal(msg.newText, "console.log('v4.8.0');");
    assert.deepEqual(feedback.length, 0, 'aprobado = sin feedback de error');
});

test('descartar: nada sale al host y el modelo recibe el rechazo', () => {
    const { sandbox, records, posted, feedback } = sandboxFor();
    sandbox.dispatchToolCalls(CALL);
    const card = records[records.length - 1];
    const deny = card.children[card.children.length - 1].children.find((b) => b.textContent === 'Descartar');
    deny.onclick();

    assert.equal(posted.filter((m) => m.type === 'toolEditFile').length, 0);
    assert.equal(feedback.length, 1);
    assert.equal(feedback[0].label, 'edit_file src/extension.ts');
    assert.match(feedback[0].content, /NO fue modificado/);
});

test('replaceAll=true viaja al host como flag', () => {
    const { sandbox, records, posted } = sandboxFor();
    sandbox.dispatchToolCalls([
        { action: 'str_replace', path: 'src/a.ts', old_text: 'x', new_text: 'y', replace_all: true }
    ]);
    const card = records[records.length - 1];
    assert.match(String(card.innerHTML), /replaceAll/, 'la tarjeta advierte el multi-reemplazo');
    card.children[card.children.length - 1].children.find((b) => b.textContent === 'Aprobar').onclick();
    const msg = posted.find((m) => m.type === 'toolEditFile');
    assert.equal(msg.replaceAll, true);
});
