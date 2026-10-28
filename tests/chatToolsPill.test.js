// Regresión: appendActivityPill estaba referenciada 13 veces en chatRouter.js
// pero nunca definida. Al llegar cualquier toolListDirResult/toolReadFileResult
// el handler lanzaba ReferenceError y el chat quedaba pegado tras "Listando...".
// node:test + vm: carga los scripts del webview con un DOM mínimo.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const posted = [];
const messagesDiv = {
    children: [],
    scrollTop: 0,
    scrollHeight: 100,
    appendChild(el) {
        this.children.push(el);
    }
};

const makeElement = () => ({
    className: '',
    style: {},
    innerHTML: '',
    appendChild() {}
});

const sandbox = {
    acquireVsCodeApi: () => ({ postMessage: (msg) => posted.push(msg) }),
    console,
    document: {
        getElementById: (id) => (id === 'messages' ? messagesDiv : null),
        createElement: () => makeElement()
    }
};
vm.createContext(sandbox);
for (const file of ['chatUtils.js', 'chatTools.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'media', file), 'utf8'), sandbox);
}

test('appendActivityPill: está definida y pinta una pill compacta', () => {
    assert.equal(typeof sandbox.appendActivityPill, 'function');
    const pill = sandbox.appendActivityPill('Listando <code>src</code>...', '📂');
    assert.ok(pill, 'debe devolver el nodo creado');
    assert.equal(messagesDiv.children.length, 1);
    assert.equal(pill.className, 'msg bot activity-pill');
    assert.ok(pill.innerHTML.includes('📂'));
    assert.ok(pill.innerHTML.includes('Listando'));
});

test('dispatchToolCalls: list_dir no lanza y envía toolListDir al host', () => {
    messagesDiv.children.length = 0;
    posted.length = 0;
    const absolutePath = path.join(path.sep, 'repo', 'demo');
    assert.doesNotThrow(() => {
        sandbox.dispatchToolCalls([{ action: 'list_dir', path: absolutePath }]);
    });
    assert.equal(posted.length, 1);
    assert.equal(posted[0].type, 'toolListDir');
    assert.equal(posted[0].path, absolutePath);
    assert.equal(messagesDiv.children.length, 1, 'debe dejar la pill de actividad');
});
