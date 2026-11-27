/**
 * Wave 073 — explorar no debe abrir archivos en el editor.
 *
 * Cada `toolReadFileResult` posteaba `openFile`: un barrido de 20 archivos
 * abría 20 pestañas. Abrir sólo tiene sentido cuando se edita (write_file).
 */
const test = require('node:test');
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
const makeElement = () => ({ className: '', style: {}, innerHTML: '', appendChild() {} });

const sandbox = {
    acquireVsCodeApi: () => ({ postMessage: (m) => posted.push(m) }),
    console,
    document: {
        getElementById: (id) => (id === 'messages' ? messagesDiv : null),
        createElement: () => makeElement()
    },
    setTimeout: (fn) => {
        fn();
        return 0;
    },
    clearTimeout() {},
    _readFileTimer: null,
    _toolContextTokens: 16000,
    _lastUserPrompt: 'lee el proyecto',
    _subTabs: [],
    _activeTabId: 'tab-1',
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
    'chatToolResults.js'
]) {
    vm.runInContext(fs.readFileSync(path.join(root, 'media', file), 'utf8'), sandbox);
}

test('wave 073: leer un archivo no lo abre en el editor', () => {
    posted.length = 0;
    recorded.length = 0;
    sandbox.handleToolResultMessage({
        type: 'toolReadFileResult',
        id: 7,
        path: 'src/a.ts',
        content: 'export const a = 1;\n'.repeat(20)
    });
    assert.equal(posted.filter((m) => m.type === 'openFile').length, 0, 'explorar no debe abrir pestañas');
    assert.equal(recorded.length, 1, 'el contenido sigue yendo al modelo');
    assert.equal(recorded[0].label, 'src/a.ts');
});

test('wave 073: escribir sí abre el archivo (estás editando)', () => {
    const handlers = fs.readFileSync(path.join(root, 'src/adapters/toolHandlers.ts'), 'utf8');
    assert.match(handlers, /await doc\.save\(\);/, 'write_file sigue guardando en disco');
    assert.match(
        handlers,
        /await doc\.save\(\);\s*\n\s*await vscode\.window\.showTextDocument\(doc, \{ preview: false \}\);/,
        'write_file abre el archivo para que el usuario vea el código'
    );
});
