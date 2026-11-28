/**
 * Wave 130 — write_file con JSON roto (comillas sin escapar dentro de
 * content): el caso real del pyproject.toml de nemotron. Reparación por
 * delimitadores en el parser webview Y en el extractToolCalls host-side.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const tc = require(path.join(root, 'out', 'core', 'toolCalls.js'));

// El EXACTO cuerpo roto del transcript (TOML con comillas sin escapar):
const BROKEN =
    '{"action": "write_file", "args": {"path": "pyproject.toml", "content": "[project]\nname = "vademecum-extractor"\nversion = "0.1.0"\n[tool.ruff]\nline-length = 100\n"}}';

test('HOST: extractToolCalls repara el write_file roto', () => {
    const calls = tc.extractToolCalls(BROKEN);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].action, 'write_file');
    assert.equal(calls[0].path, 'pyproject.toml');
    assert.ok(calls[0].content.startsWith('[project]'));
    assert.ok(calls[0].content.includes('"vademecum-extractor"'));
    assert.ok(calls[0].content.trimEnd().endsWith('line-length = 100'));
});

test('WEBVIEW: parseToolCalls repara el write_file roto', () => {
    const sandbox = {
        console,
        setTimeout: () => 0,
        clearTimeout() {},
        document: { getElementById: () => null, createElement: () => ({}) }
    };
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(root, 'media', 'chatJsonRepair.js'), 'utf8'), sandbox);
    vm.runInContext(fs.readFileSync(path.join(root, 'media', 'chatToolParser.js'), 'utf8'), sandbox);
    const out = sandbox.parseToolCalls(BROKEN);
    assert.equal(out.toolCalls.length, 1);
    assert.equal(out.toolCalls[0].action, 'write_file');
    assert.equal(out.toolCalls[0].path, 'pyproject.toml');
    assert.ok(out.toolCalls[0].content.includes('"vademecum-extractor"'));
});

test('los JSON válidos siguen funcionando (regresión cero)', () => {
    const ok = tc.extractToolCalls(
        '[TOOL_CALL]{"tool":"write_file","args":{"path":"a.txt","content":"hola mundo"}}[/END_TOOL]'
    );
    assert.equal(ok.length, 1);
    assert.equal(ok[0].content, 'hola mundo');
});
