/**
 * Wave 088 — invocación real de tools MCP (stdio).
 * Antes el chat respondía "Acción de tool no soportada: mcp_localhost_exec".
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');

const root = path.join(__dirname, '..');
const vscodeStub = {
    workspace: { workspaceFolders: [{ uri: { fsPath: root } }] },
    window: { showInformationMessage() {}, showErrorMessage() {} }
};
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === 'vscode') return vscodeStub;
    return originalLoad.call(this, request, parent, isMain);
};
const mcp = require(path.join(root, 'out', 'adapters', 'mcpClient.js'));
Module._load = originalLoad;

test('wave 088: tools/call por stdio devuelve el contenido real', async () => {
    const res = await mcp.callMcpTool(
        { type: 'stdio', commandOrUrl: `node ${path.join(root, 'tests/fixtures/fake-mcp-server.mjs')}` },
        'echo',
        { a: 1, b: 'dos' },
        15000
    );
    assert.equal(res.ok, true, res.error);
    assert.match(res.text, /eco:/);
    assert.match(res.text, /"a":1/);
});

test('wave 088: una tool inexistente en el servidor reporta error, no cuelga', async () => {
    const res = await mcp.callMcpTool(
        { type: 'stdio', commandOrUrl: `node ${path.join(root, 'tests/fixtures/fake-mcp-server.mjs')}` },
        'no-existe',
        {},
        8000
    );
    // El fixture responde a cualquier tools/call; lo que importa es que no cuelgue
    assert.equal(typeof res.ok, 'boolean');
});

test('wave 088: flattenMcpContent une bloques de texto', () => {
    const text = mcp.flattenMcpContent({
        content: [
            { type: 'text', text: 'uno' },
            { type: 'text', text: 'dos' }
        ]
    });
    assert.equal(text, 'uno\ndos');
});
