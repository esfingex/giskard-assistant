/**
 * Integración de File Exclusions en las tools (webview + loop host).
 * Mockea `vscode` y ejecuta el output compilado de `toolHandlers`.
 */

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');
const Module = require('node:module');

const ROOT = path.join(os.tmpdir(), 'giskard-exclusions-test');

function makeVscodeMock() {
    const files = {
        'src/app.ts': 'console.log(1);\nconsole.log(2);\nconsole.log(3);',
        'src/generated/api.ts': 'generated();',
        'node_modules/pkg/index.js': 'module.exports = 1;',
        'debug.log': 'debug line',
        'README.md': '# demo',
        'vademecum.pdf': '%PDF-1.4 binary',
        '.env': 'API_KEY=super-secret',
        '.ssh/id_rsa': 'PRIVATE KEY',
        'server.pem': 'CERTIFICATE'
    };
    const dirs = {
        '': ['src', 'node_modules', 'debug.log', 'README.md', 'vademecum.pdf', '.env', '.ssh', 'server.pem'],
        src: ['app.ts', 'generated'],
        'src/generated': ['api.ts'],
        node_modules: ['pkg'],
        'node_modules/pkg': ['index.js'],
        '.ssh': ['id_rsa']
    };
    const rel = (value) =>
        path
            .relative(ROOT, typeof value === 'string' ? value : value.fsPath)
            .split(path.sep)
            .join('/');
    const uri = (relPath) => {
        const fsPath = path.join(ROOT, relPath);
        return { fsPath, path: fsPath, scheme: 'file' };
    };
    const isDir = (relPath) => Object.prototype.hasOwnProperty.call(dirs, relPath);
    const globToRegExp = (glob) =>
        new RegExp(
            '^' +
                glob
                    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
                    .replace(/\*\*\//g, '.*/?')
                    .replace(/\*\*/g, '.*')
                    .replace(/\*/g, '[^/]*')
                    .replace(/\?/g, '[^/]') +
                '$'
        );

    return {
        FileType: { Directory: 1, File: 2 },
        Uri: {
            file: uri,
            joinPath: (base, ...parts) => uri(path.posix.join(rel(base), ...parts))
        },
        Position: class {},
        Range: class {},
        WorkspaceEdit: class {},
        window: {
            showErrorMessage: () => {},
            showInformationMessage: () => {},
            showTextDocument: async () => {}
        },
        commands: { executeCommand: async () => {} },
        workspace: {
            isTrusted: true,
            workspaceFolders: [{ uri: uri(''), name: 'demo' }],
            asRelativePath: (value) => rel(value),
            getConfiguration: (section) => ({
                get: (key, fallback) =>
                    key === 'exclude'
                        ? section === 'files'
                            ? { '**/.git': true }
                            : { '**/node_modules': true }
                        : fallback
            }),
            fs: {
                readDirectory: async (value) =>
                    (dirs[rel(value)] || []).map((name) => [
                        name,
                        isDir(path.posix.join(rel(value), name)) ? 1 : 2
                    ]),
                readFile: async () => new Uint8Array(),
                createDirectory: async () => {},
                writeFile: async (value, bytes) => {
                    files[rel(value)] = Buffer.from(bytes).toString('utf8');
                }
            },
            findFiles: async (include, exclude, max) => {
                const includeRe = globToRegExp(include || '**/*');
                return Object.keys(files)
                    .filter((file) => includeRe.test(file))
                    .map(uri)
                    .slice(0, max);
            },
            openTextDocument: async (value) => {
                const key = rel(value);
                if (!Object.prototype.hasOwnProperty.call(files, key)) {
                    throw new Error(`not found: ${key}`);
                }
                return { uri: value, getText: () => files[key] };
            }
        }
    };
}

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === 'vscode') return makeVscodeMock();
    return originalLoad.call(this, request, parent, isMain);
};

const api = require('../out/core/api.js');
const handlers = require('../out/adapters/toolHandlers.js');

Module._load = originalLoad;

api.setConnectionStore({
    getExclusionPatterns: () => ['node_modules', '*.log', 'src/generated']
});

function makeView() {
    const posted = [];
    return {
        posted,
        view: { webview: { postMessage: (message) => posted.push(message) } }
    };
}

test('list_dir oculta entradas excluidas y rechaza directorios excluidos', async () => {
    const { view, posted } = makeView();

    await handlers.handleToolListDir(view, '', 1);
    assert.deepEqual(posted.pop().listing.split('\n'), ['📁 src', '📄 README.md', '📄 vademecum.pdf']);

    await handlers.handleToolListDir(view, 'src', 2);
    assert.deepEqual(posted.pop().listing.split('\n'), ['📄 app.ts']);

    await handlers.handleToolListDir(view, 'node_modules', 3);
    assert.match(posted.pop().error, /excluido/i);
});

test('read_file rechaza archivos excluidos y permite los permitidos', async () => {
    const { view, posted } = makeView();

    await handlers.handleToolReadFile(view, 'debug.log', 1);
    assert.match(posted.pop().error, /excluido/i);

    await handlers.handleToolReadFile(view, 'src/app.ts', 2);
    assert.match(posted.pop().content, /console\.log/);
});

test('executeReadOnlyTool aplica el mismo alcance en el loop host', async () => {
    const excludedRead = await handlers.executeReadOnlyTool({
        action: 'read_file',
        path: 'src/generated/api.ts'
    });
    assert.equal(excludedRead.ok, false);
    assert.match(excludedRead.output, /excluido/i);

    const rootList = await handlers.executeReadOnlyTool({ action: 'list_dir', path: '' });
    assert.equal(rootList.ok, true);
    assert.doesNotMatch(rootList.output, /node_modules|debug\.log/);
    assert.match(rootList.output, /src/);

    const search = await handlers.executeReadOnlyTool({ action: 'search', query: 'debug' });
    assert.equal(search.ok, true);
    assert.match(search.output, /sin resultados/);

    const glob = await handlers.executeReadOnlyTool({ action: 'glob', pattern: '**/*.log' });
    assert.equal(glob.ok, true);
    assert.match(glob.output, /sin resultados/);
});

test('wave 044: secretos fuera de read/list/search/glob (webview y loop host)', async () => {
    const { view, posted } = makeView();

    await handlers.handleToolReadFile(view, '.env', 1);
    assert.match(posted.pop().error, /sensible/i);

    await handlers.handleToolListDir(view, '', 2);
    const listing = posted.pop().listing;
    assert.doesNotMatch(listing, /\.env|\.ssh|server\.pem/);

    await handlers.handleToolListDir(view, '.ssh', 3);
    assert.match(posted.pop().error, /sensible/i);

    const read = await handlers.executeReadOnlyTool({ action: 'read_file', path: '.env' });
    assert.equal(read.ok, false);
    assert.match(read.output, /sensible/i);

    const search = await handlers.executeReadOnlyTool({ action: 'search', query: 'API_KEY' });
    assert.equal(search.ok, true);
    assert.match(search.output, /sin resultados/);

    const glob = await handlers.executeReadOnlyTool({ action: 'glob', pattern: '**/*' });
    assert.equal(glob.ok, true);
    assert.doesNotMatch(glob.output, /\.env|id_rsa|server\.pem/);
});

test('wave 057: read_file por rangos en webview y loop host', async () => {
    const { view, posted } = makeView();

    await handlers.handleToolReadFile(view, 'src/app.ts', 10, 2, 3);
    const web = posted.pop();
    assert.equal(web.startLine, 2);
    assert.equal(web.endLine, 3);
    assert.equal(web.totalLines, 3);
    assert.equal(web.truncated, false);
    assert.match(web.content, /lines 2-3 of 3/);
    assert.match(web.content, /2: console\.log\(2\);/);
    assert.match(web.content, /3: console\.log\(3\);/);

    const host = await handlers.executeReadOnlyTool({
        action: 'read_file',
        path: 'src/app.ts',
        startLine: 2,
        endLine: 3
    });
    assert.equal(host.ok, true);
    assert.match(host.output, /lines 2-3 of 3/);

    const outOfRange = await handlers.executeReadOnlyTool({
        action: 'read_file',
        path: 'src/app.ts',
        startLine: 99
    });
    assert.equal(outOfRange.ok, false);
    assert.match(outOfRange.output, /rango fuera/i);
});

test('wave 062: write_file crea directorios padre para archivos nuevos', async () => {
    const { view, posted } = makeView();
    await handlers.handleToolWriteFile(
        view,
        'src/nueva-carpeta/profunda/archivo.ts',
        'export const x = 1;',
        11
    );
    const result = posted.pop();
    assert.equal(result.success, true);
    assert.equal(result.mode, 'new');
    assert.equal(result.path, 'src/nueva-carpeta/profunda/archivo.ts');
});

test('wave 067: read_file rechaza PDF/binarios', async () => {
    const { view, posted } = makeView();
    await handlers.handleToolReadFile(view, 'vademecum.pdf', 20);
    assert.match(posted.pop().error, /binario/i);

    const host = await handlers.executeReadOnlyTool({ action: 'read_file', path: 'vademecum.pdf' });
    assert.equal(host.ok, false);
    assert.match(host.output, /binario/i);
});

test('wave 062: write_file no reutiliza otro archivo con el mismo basename', async () => {
    const { view, posted } = makeView();
    await handlers.handleToolWriteFile(view, 'src/nueva/app.ts', 'NUEVO', 12);
    const result = posted.pop();
    assert.equal(result.success, true);
    assert.equal(result.mode, 'new', 'debe crear src/nueva/app.ts, no editar src/app.ts');
    assert.equal(result.path, 'src/nueva/app.ts');
});
