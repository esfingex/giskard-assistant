// Regresión: appendActivityPill estaba referenciada 13 veces en chatRouter.js
// pero nunca definida. Al llegar cualquier toolListDirResult/toolReadFileResult
// el handler lanzaba ReferenceError y el chat quedaba pegado tras "Listando...".
// node:test + vm: carga los scripts del webview con un DOM mínimo.
const { test, beforeEach } = require('node:test');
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
for (const file of [
    'chatUtils.js',
    'chatToolParser.js',
    'chatToolApproval.js',
    'chatWebTools.js',
    'chatTools.js'
]) {
    vm.runInContext(fs.readFileSync(path.join(root, 'media', file), 'utf8'), sandbox);
}

// Wave 072: el guard anti-repetición es por turno; cada test arranca limpio.
beforeEach(() => {
    vm.runInContext('_turnToolCalls = [];', sandbox);
});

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

// ── Regresión: "Acción desconocida" al revisar el proyecto ──────────────────
// El JSON dentro de [TOOL_CALL] lo veían el parser de tags y el de JSON suelto:
// se despachaba dos veces, la primera sin `action` y caía en el default.

test('parseToolCalls: forma tool/args dentro de tag se normaliza una sola vez', () => {
    const text = 'Revisando [TOOL_CALL] {"tool":"list_dir","args":{"path":"src"}} [/END_TOOL] ahora.';
    const { cleanText, toolCalls } = sandbox.parseToolCalls(text);
    assert.equal(toolCalls.length, 1, 'no debe duplicarse el mismo tool call');
    assert.equal(toolCalls[0].action, 'list_dir');
    assert.equal(toolCalls[0].path, 'src');
    assert.ok(!cleanText.includes('[TOOL_CALL]'));
    assert.ok(cleanText.includes('Revisando'));
});

test('parseToolCalls: deduplica aunque el tag y el JSON suelto usen forma distinta', () => {
    const text =
        '[TOOL_CALL] {"tool":"read_file","args":{"path":"src/a.ts"}} [/END_TOOL]\n' +
        '{"action":"read_file","path":"src/a.ts"}';
    const { toolCalls } = sandbox.parseToolCalls(text);
    assert.equal(toolCalls.length, 1);
    assert.equal(toolCalls[0].action, 'read_file');
    assert.equal(toolCalls[0].path, 'src/a.ts');
});

test('dispatchToolCalls: acepta alias ls y forma tool/args', () => {
    messagesDiv.children.length = 0;
    posted.length = 0;
    const absolutePath = path.join(path.sep, 'repo', 'demo');
    assert.doesNotThrow(() => {
        sandbox.dispatchToolCalls([{ tool: 'ls', args: { path: absolutePath } }]);
    });
    assert.equal(posted.length, 1);
    assert.equal(posted[0].type, 'toolListDir');
    assert.equal(posted[0].path, absolutePath);
});

test('dispatchToolCalls: read_file con args anidado llega al host con la ruta', () => {
    messagesDiv.children.length = 0;
    posted.length = 0;
    assert.doesNotThrow(() => {
        sandbox.dispatchToolCalls([{ action: 'read_file', args: { path: 'src/a.ts' } }]);
    });
    assert.equal(posted.length, 1);
    assert.equal(posted[0].type, 'toolReadFile');
    assert.equal(posted[0].path, 'src/a.ts');
});
