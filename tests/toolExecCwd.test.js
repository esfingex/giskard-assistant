/**
 * Wave 079 — `exec` corre LOCAL en el workspace.
 *
 * Antes se delegaba al `/exec` del connector y su allowlist devolvía
 * 403 ("Comando no permitido para la IA/Cliente 'vscode-assistant': pip
 * install pdfplumber"). giskard-sys queda como proveedor de modelos: sus
 * políticas son para sus propios agentes.
 *
 * También cubre el split comando/args: el modelo manda todo en `command`.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');

const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'giskard-exec-'));

const vscodeStub = {
    workspace: {
        isTrusted: true,
        workspaceFolders: [{ uri: { fsPath: workspaceRoot }, name: 'demo' }],
        getConfiguration: () => ({ get: (_key, fallback) => fallback }),
        asRelativePath: (uri) => String((uri && uri.fsPath) || uri),
        fs: { readFile: async () => new Uint8Array() }
    },
    window: {
        showErrorMessage: () => {},
        showInformationMessage: () => {},
        showTextDocument: async () => {}
    },
    Uri: {
        file: (p) => ({ fsPath: p, scheme: 'file' }),
        joinPath: (...parts) => ({ fsPath: parts.join('/') })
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
const handlers = require(path.join(__dirname, '..', 'out', 'adapters', 'toolHandlers.js'));
const localExec = require(path.join(__dirname, '..', 'out', 'core', 'localExec.js'));
Module._load = originalLoad;

function viewCollector() {
    const posted = [];
    return { posted, view: { webview: { postMessage: (m) => posted.push(m) } } };
}

test('wave 079: exec corre en el cwd del workspace (sin connector)', async () => {
    const { posted, view } = viewCollector();
    await handlers.handleToolExec(view, 'node', ['-e', 'process.stdout.write(process.cwd())'], 7);
    const msg = posted.pop();
    assert.equal(msg.type, 'toolExecResult');
    assert.equal(String(msg.output).trim(), workspaceRoot, 'el cwd es el del workspace');
});

test('wave 079: exit != 0 devuelve error al modelo, no un falso OK', async () => {
    const { posted, view } = viewCollector();
    await handlers.handleToolExec(view, 'node', ['-e', 'process.exit(3)'], 8);
    const msg = posted.pop();
    assert.match(String(msg.error), /código 3|codigo 3/);
});

test('wave 079: comando inexistente da un error accionable', async () => {
    const { posted, view } = viewCollector();
    await handlers.handleToolExec(view, 'giskard-no-existe-xyz', [], 9);
    const msg = posted.pop();
    assert.match(String(msg.error), /No se encontró/);
});

test('wave 079: "python stats.py" se separa en comando + args', () => {
    const parsed = localExec.normalizeExec('python stats.py --flag', []);
    assert.equal(parsed.command, 'python');
    assert.deepEqual(parsed.args, ['stats.py', '--flag']);
    assert.equal(parsed.error, undefined);
});

test('wave 079: comando con metacaracteres de shell se rechaza', () => {
    const parsed = localExec.normalizeExec('rm;reboot', []);
    assert.match(String(parsed.error), /metacaracteres/);
});

test('wave 079: el split del webview y el del host dan lo mismo', () => {
    const sandbox = {
        console,
        acquireVsCodeApi: () => ({ postMessage() {} }),
        document: { addEventListener() {}, getElementById: () => null },
        window: { addEventListener() {} }
    };
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'media', 'chatUtils.js'), 'utf8'), sandbox);
    const cases = [
        'python stats.py',
        'npm run build -- --watch',
        'git commit -m "mensaje con espacios"',
        "pytest -k 'no lento'",
        ''
    ];
    for (const input of cases) {
        const js = sandbox.splitCommandLine(input);
        const host = localExec.splitCommandLine(input);
        // objetos de otro realm: comparar serializado
        assert.equal(JSON.stringify(js), JSON.stringify(host), `divergen en: ${input}`);
    }
});

test('wave 083: bash -c se rechaza con instrucción (nada de shell intermedio)', () => {
    const parsed = localExec.normalizeExec('bash', ['-c', 'source venv/bin/activate && pip install x']);
    assert.match(String(parsed.error), /binario directo/);
    assert.match(String(parsed.error), /\.venv\/bin\/pip/);
});

test('wave 083: PEP 668 agrega la sugerencia del venv al error', async () => {
    const { posted, view } = viewCollector();
    await handlers.handleToolExec(
        view,
        'node',
        ['-e', "console.error('error: externally-managed-environment');process.exit(1)"],
        10
    );
    const msg = posted.pop();
    assert.match(String(msg.error), /externally-managed-environment/);
    assert.match(String(msg.error), /Sugerencia/);
    assert.match(String(msg.error), /\.venv\/bin\/pip/);
    assert.match(String(msg.error), /entorno local del/);
});

test('wave 083: el system prompt enseña el flujo de venv', () => {
    const fsSync = require('node:fs');
    const pb = fsSync.readFileSync(path.join(__dirname, '..', 'src', 'adapters', 'promptBuilder.ts'), 'utf8');
    assert.match(pb, /• DEPENDENCIAS Y ENTORNOS/);
    assert.match(pb, /Python: "python3 -m venv \.venv"/);
    assert.match(pb, /Node: dependencias locales/);
    assert.match(pb, /Rust: "cargo add/);
    assert.match(pb, /Nunca uses sudo, --break-system-packages/);
});

test('wave 084: el resultado informa qué cambió en el workspace', async () => {
    const { posted, view } = viewCollector();
    await handlers.handleToolExec(
        view,
        'node',
        ['-e', "require('fs').mkdirSync('nuevo-dir',{recursive:true})"],
        11
    );
    const msg = posted.pop();
    assert.match(String(msg.output), /\[workspace tras el comando\]/);
    assert.match(String(msg.output), /creados: nuevo-dir/);
    require('node:fs').rmSync(path.join(workspaceRoot, 'nuevo-dir'), {
        recursive: true,
        force: true
    });
});

test('wave 084: snapshot y diff no mienten con archivos modificados', async () => {
    const snap = require(path.join(__dirname, '..', 'out', 'core', 'workspaceSnapshot.js'));
    const f = path.join(workspaceRoot, 'a.txt');
    fs.writeFileSync(f, 'uno');
    const before = await snap.snapshotTree(workspaceRoot);
    fs.writeFileSync(f, 'dos mas largo');
    const after = await snap.snapshotTree(workspaceRoot);
    const delta = snap.diffSnapshots(before, after);
    assert.deepEqual(delta.modified, ['a.txt']);
    assert.equal(snap.describeDelta({ created: [], modified: [], deleted: [], truncated: false }), '');
});
