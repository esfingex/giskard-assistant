/**
 * Wave 069 — Prueba controlada del flujo real:
 * rawText de NIM (tool call truncado) → parser del webview → tarjeta de
 * aprobación → clic Aprobar → handleToolWriteFile real → archivo en disco →
 * feedback al modelo.
 *
 * No usa VS Code UI ni red: valida la cadena de lógica con el texto exacto
 * que el modelo emitió.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');

const root = path.join(__dirname, '..');
const raw = fs.readFileSync(path.join(__dirname, 'fixtures', 'nim-write-truncated.txt'), 'utf8');

function makeEl(tag) {
    const el = {
        tagName: tag,
        className: '',
        style: {},
        innerHTML: '',
        textContent: '',
        value: '',
        checked: false,
        disabled: false,
        children: [],
        parent: null,
        onclick: null,
        scrollTop: 0,
        scrollHeight: 0,
        appendChild(child) {
            child.parent = this;
            this.children.push(child);
            return child;
        },
        remove() {
            if (!this.parent) return;
            const idx = this.parent.children.indexOf(this);
            if (idx >= 0) this.parent.children.splice(idx, 1);
        },
        setAttribute() {},
        getAttribute() {
            return null;
        },
        addEventListener() {},
        contains() {
            return false;
        },
        querySelector() {
            return null;
        },
        querySelectorAll() {
            return [];
        },
        classList: {
            add() {},
            remove() {},
            toggle() {},
            contains() {
                return false;
            }
        }
    };
    return el;
}

function walk(node, out = []) {
    out.push(node);
    for (const child of node.children || []) walk(child, out);
    return out;
}

function loadWebview() {
    const messages = makeEl('div');
    const posted = [];
    const feedback = [];
    const sandbox = {
        console,
        acquireVsCodeApi: () => ({ postMessage: (message) => posted.push(message) }),
        document: {
            getElementById: (id) => (id === 'messages' ? messages : null),
            createElement: (tag) => makeEl(tag),
            body: { contains: () => true },
            addEventListener() {}
        },
        window: { addEventListener() {} },
        // timers inmediatos: no queremos esperar 600ms para el follow-up
        setTimeout: (fn) => {
            fn();
            return 0;
        },
        clearTimeout() {},
        _toolPermissionMode: 'ask',
        _toolApprovalTimeout: 0,
        _pendingApproval: false,
        _readFileTimer: null,
        _toolContextTokens: 16000,
        // chatState.js no se carga en este harness; el dispatcher (wave 072)
        // necesita el acumulado del turno para el guard anti-repetición.
        _turnToolResults: [],
        _lastUserPrompt: 'lee el proyecto y genera un python que pase el PDF a txt',
        recordToolResult: (label, content) => feedback.push({ label, content }),
        flushToolBatch: () => feedback.push({ flush: true })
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
    return { sandbox, messages, posted, feedback };
}

function loadHost(tempRoot) {
    const uri = (p) => ({ fsPath: p, path: p, scheme: 'file' });
    const vscodeStub = {
        workspace: {
            isTrusted: true,
            workspaceFolders: [{ uri: uri(tempRoot), name: 'e2e' }],
            getConfiguration: () => ({
                get: (key, fallback) => {
                    if (key === 'allowedWriteRoots') return [];
                    if (key === 'workspaceSandbox') return true;
                    return fallback;
                }
            }),
            asRelativePath: (value) => path.relative(tempRoot, value.fsPath || value),
            fs: {
                createDirectory: async () => {},
                writeFile: async (target, bytes) => fs.writeFileSync(target.fsPath, Buffer.from(bytes)),
                readFile: async () => new Uint8Array(),
                readDirectory: async (target) =>
                    fs
                        .readdirSync(target.fsPath, { withFileTypes: true })
                        .map((entry) => [entry.name, entry.isDirectory() ? 1 : 2])
            },
            findFiles: async () => [],
            openTextDocument: async (target) => {
                if (!fs.existsSync(target.fsPath)) throw new Error('not found');
                return {
                    uri: target,
                    getText: () => fs.readFileSync(target.fsPath, 'utf8'),
                    save: async () => {}
                };
            }
        },
        window: {
            showTextDocument: async () => {},
            showErrorMessage() {},
            showInformationMessage() {}
        },
        Uri: {
            file: uri,
            joinPath: (base, ...parts) => uri(path.join(base.fsPath, ...parts))
        },
        Position: class {},
        Range: class {},
        WorkspaceEdit: class {},
        FileType: { Directory: 1, File: 2 }
    };
    const originalLoad = Module._load;
    Module._load = function (request, parent, isMain) {
        if (request === 'vscode') return vscodeStub;
        return originalLoad.call(this, request, parent, isMain);
    };
    const handlers = require(path.join(root, 'out', 'adapters', 'toolHandlers.js'));
    Module._load = originalLoad;
    return handlers;
}

test('wave 069: raw NIM truncado → tarjeta → archivo real → feedback', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'giskard-e2e-'));
    fs.writeFileSync(path.join(tempRoot, 'vademecum_2013.pdf'), '%PDF-1.4');
    const handlers = loadHost(tempRoot);
    const { sandbox, messages, posted, feedback } = loadWebview();
    const parsed = sandbox.parseToolCalls(raw);
    assert.equal(parsed.toolCalls.length, 1, 'el raw real debe producir un único write_file');
    assert.equal(parsed.toolCalls[0].action, 'write_file');
    assert.equal(parsed.toolCalls[0].path, 'pdf_to_text.py');

    sandbox.dispatchToolCalls(parsed.toolCalls);
    const all = walk(messages);
    const card = all.find((el) => String(el.className).includes('giskard-card'));
    const approve = all.find((el) => String(el.textContent) === 'Aprobar');
    assert.ok(card, 'debe mostrarse la tarjeta de aprobación');
    assert.ok(approve, 'debe existir el botón Aprobar');

    approve.onclick();
    const writeMessage = posted.find((m) => m.type === 'toolWriteFile');
    assert.ok(writeMessage, 'Aprobar debe emitir toolWriteFile');
    assert.equal(writeMessage.path, 'pdf_to_text.py');

    try {
        // Primer paso: "lee el proyecto" → list_dir real sobre el workspace temporal.
        sandbox.dispatchToolCalls([{ action: 'list_dir', path: '.' }]);
        const listMessage = posted.find((m) => m.type === 'toolListDir');
        assert.ok(listMessage, 'list_dir debe emitirse al host');
        const listPosted = [];
        await handlers.handleToolListDir(
            { webview: { postMessage: (message) => listPosted.push(message) } },
            '.',
            100
        );
        const listResult = listPosted.pop();
        assert.match(String(listResult.listing), /vademecum_2013\.pdf/);
        sandbox.handleToolResultMessage({
            type: 'toolListDirResult',
            id: 100,
            path: '.',
            listing: listResult.listing
        });
        assert.ok(
            feedback.some((f) => /listado/.test(f.label || '')),
            'el listado debe volver al modelo'
        );

        const hostPosted = [];
        await handlers.handleToolWriteFile(
            { webview: { postMessage: (message) => hostPosted.push(message) } },
            writeMessage.path,
            writeMessage.content,
            101
        );
        const result = hostPosted.pop();
        assert.equal(result.success, true, JSON.stringify(result));
        const created = path.join(tempRoot, 'pdf_to_text.py');
        assert.equal(fs.existsSync(created), true, 'el archivo debe existir');
        const content = fs.readFileSync(created, 'utf8');
        assert.equal(content, writeMessage.content);
        assert.match(content, /pdfplumber/);
        assert.match(content, /if __name__ == "__main__":/);

        // Simula el resultado del host en el webview: debe re-inyectar el OK.
        sandbox.handleToolResultMessage({
            type: 'toolWriteFileResult',
            id: 101,
            path: 'pdf_to_text.py',
            success: true
        });
        assert.ok(
            feedback.some((f) => f.label && /write_file pdf_to_text\.py/.test(f.label)),
            'el éxito debe encolar feedback para el modelo'
        );
        assert.ok(
            feedback.some((f) => f.flush),
            'el feedback debe disparar flushToolBatch'
        );
    } finally {
        fs.rmSync(tempRoot, { recursive: true, force: true });
    }
});
