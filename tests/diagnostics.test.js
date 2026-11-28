/**
 * Wave 125 — get_diagnostics: ojos sobre el panel Problemas (lazo cerrado
 * editor-nativo). Formato puro testeable + read-only del loop.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const toolCalls = require(path.join(__dirname, '..', 'out', 'core', 'toolCalls.js'));

test('get_diagnostics es read-only (sin aprobación, como read_file)', () => {
    assert.equal(toolCalls.isReadOnlyAction('get_diagnostics'), true);
});

test('extractToolCalls: get_diagnostics sin args → acción limpia', () => {
    const calls = toolCalls.extractToolCalls('[TOOL_CALL]{"tool":"get_diagnostics","args":{}}[/END_TOOL]');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].action, 'get_diagnostics');
});
