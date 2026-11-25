/**
 * Wave 065 — allowedWriteRoots: el sandbox acepta raíces extra absolutas
 * (realpath) además del workspace, y sigue rechazando el resto.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'giskard-ws-'));
const extra = fs.mkdtempSync(path.join(os.tmpdir(), 'giskard-extra-'));
fs.writeFileSync(path.join(extra, 'inside.ts'), 'export const x = 1;');

const uri = (p) => ({ fsPath: p, path: p, scheme: 'file' });
const vscodeStub = {
    workspace: {
        workspaceFolders: [{ uri: uri(root), name: 'root' }],
        getConfiguration: () => ({
            get: (key, fallback) => {
                if (key === 'allowedWriteRoots') return [extra];
                if (key === 'workspaceSandbox') return true;
                return fallback;
            }
        }),
        asRelativePath: (value) => path.relative(root, value.fsPath || value),
        fs: {
            readFile: async () => new Uint8Array(),
            writeFile: async () => {},
            createDirectory: async () => {}
        }
    },
    Uri: {
        file: uri,
        joinPath: (base, ...parts) => uri(path.join(base.fsPath, ...parts))
    },
    FileType: { Directory: 1, File: 2 }
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === 'vscode') return vscodeStub;
    return originalLoad.call(this, request, parent, isMain);
};
const tw = require(path.join(__dirname, '..', 'out', 'adapters', 'toolWorkspace.js'));
Module._load = originalLoad;

test.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(extra, { recursive: true, force: true });
});

test('wave 065: isUriInsideWorkspace acepta workspace y raíz extra', async () => {
    assert.equal(await tw.isUriInsideWorkspace(uri(path.join(root, 'x.ts'))), true);
    assert.equal(await tw.isUriInsideWorkspace(uri(path.join(extra, 'inside.ts'))), true);
    assert.equal(await tw.isUriInsideWorkspace(uri(path.join(os.tmpdir(), 'giskard-outside.ts'))), false);
});

test('wave 065: canWriteWorkspacePath permite la raíz extra y rechaza fuera', async () => {
    const allowed = await tw.canWriteWorkspacePath(path.join(extra, 'nuevo.ts'));
    assert.ok(allowed, 'la raíz extra debe permitir escritura');

    const denied = await tw.canWriteWorkspacePath(
        path.join(os.tmpdir(), `giskard-out-${Date.now()}`, 'nuevo.ts')
    );
    assert.equal(denied, null, 'fuera de workspace/raíces debe rechazarse');
});
