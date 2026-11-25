/**
 * Wave 075 — dos tool calls sin cierre en la misma respuesta.
 *
 * Visto en vivo con nemotron: emitió `<tool_call>` para `write_file`
 * (stats.py) y después otro `<tool_call>` para `run_in_terminal`, ambos SIN
 * `</tool_call>`. El parser usaba `lastIndexOf('<tool_call>')`, así que
 * recuperaba sólo el último: la escritura se perdía y el usuario veía
 * "⚠️ Acción de tool no soportada: run_in_terminal".
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const sandbox = { console };
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(root, 'media/chatToolParser.js'), 'utf8'), sandbox);

const raw = fs.readFileSync(path.join(root, 'tests/fixtures/nim-double-toolcall.txt'), 'utf8');

test('wave 075: recupera TODOS los tool calls sin cierre', () => {
    const parsed = sandbox.parseToolCalls(raw);
    const actions = parsed.toolCalls.map((c) => c.action);
    assert.ok(actions.includes('write_file'), 'la escritura no se debe perder');
    assert.ok(actions.includes('run_in_terminal'), 'el segundo tag también se recupera');
    assert.equal(
        sandbox.canonicalToolAction('run_in_terminal'),
        'exec',
        'el dispatcher lo normaliza a exec'
    );
    const write = parsed.toolCalls.find((c) => c.action === 'write_file');
    assert.equal(write.path, 'stats.py');
    assert.match(String(write.content), /count_pages|contar_paginas|Total de páginas/);
});

test('wave 075: el texto visible no conserva el JSON de las tools', () => {
    const parsed = sandbox.parseToolCalls(raw);
    assert.doesNotMatch(parsed.cleanText, /"action":\s*"write_file"/);
    assert.doesNotMatch(parsed.cleanText, /run_in_terminal/);
});

test('wave 075: run_in_terminal se mapea a exec (pasa por aprobación)', () => {
    for (const alias of ['run_in_terminal', 'run_command', 'bash', 'shell']) {
        assert.equal(sandbox.canonicalToolAction(alias), 'exec', `${alias} → exec`);
    }
});
