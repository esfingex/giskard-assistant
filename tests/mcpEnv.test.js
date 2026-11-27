/**
 * Wave 115 — campo env para MCP servers (patrón OpenCode mcp/stdio.ts).
 * El cliente corre shell:false sin env propio; el prefijo `env K=V ...`
 * en commandOrUrl se parsea y se inyecta en el spawn.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');

const vscodeStub = { workspace: { workspaceFolders: [{ uri: { fsPath: '/tmp' } }] } };
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === 'vscode') return vscodeStub;
    return originalLoad.call(this, request, parent, isMain);
};
const client = require(path.join(__dirname, '..', 'out', 'adapters', 'mcpClient.js'));
Module._load = originalLoad;

test('splitWithEnv: sin prefijo → argv intacto y env vacío', () => {
    const r = client.splitWithEnv('npx -y @modelcontextprotocol/server-filesystem /tmp/ws');
    assert.deepEqual(r.argv, ['npx', '-y', '@modelcontextprotocol/server-filesystem', '/tmp/ws']);
    assert.deepEqual(r.env, {});
});

test('splitWithEnv: prefijo env K=V → argv limpio + mapa de env', () => {
    const r = client.splitWithEnv('env SEARXNG_URL=http://localhost:8888 npx -y mcp-searxng');
    assert.deepEqual(r.argv, ['npx', '-y', 'mcp-searxng']);
    assert.equal(r.env.SEARXNG_URL, 'http://localhost:8888');
});

test('splitWithEnv: múltiples vars y valores con espacios citados', () => {
    const r = client.splitWithEnv('env A=1 B="texto con espacios" node server.js');
    assert.equal(r.argv.join(' '), 'node server.js');
    assert.equal(r.env.A, '1');
    assert.equal(r.env.B, 'texto con espacios');
});

test('splitWithEnv: identificadores raros no se comen como K=V', () => {
    const r = client.splitWithEnv('env npx -y pkg');
    // 'npx' no matchea K=V → queda como comando
    assert.equal(r.argv[0], 'npx');
    assert.deepEqual(r.env, {});
});

test('INTEGRACIÓN real: discovery de mcp-searxng con prefijo env → 4 tools', { timeout: 60000 }, async () => {
    const tools = await client.queryStdioMcpTools('env SEARXNG_URL=http://localhost:8888 npx -y mcp-searxng');
    assert.ok(Array.isArray(tools) && tools.length >= 3, `esperaba >=3 tools, hubo ${tools.length}`);
    assert.ok(tools.some((t) => t.id === 'searxng_web_search'));
    assert.ok(tools.every((t) => t.enabled !== false));
});
