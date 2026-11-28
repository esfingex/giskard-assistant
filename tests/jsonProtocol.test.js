/**
 * Waves 132/133 — protocolo JSON forzado (Ollama loop) + few-shot.
 * parseStructuredReply puro + el flag de formato por detección de protocolo.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const core = require(path.join(__dirname, '..', 'out', 'core', 'agentLoopCore.js'));
const mp = require(path.join(__dirname, '..', 'out', 'core', 'modelProfiles.js'));

test('parseStructuredReply: {"thought","tool","args"} → call + texto visible', () => {
    const r = core.parseStructuredReply(
        '{"thought": "leo el plan", "tool": "read_file", "args": {"path": "plan.md"}}'
    );
    assert.ok(r);
    assert.equal(r.calls.length, 1);
    assert.equal(r.calls[0].action, 'read_file');
    assert.equal(r.calls[0].path, 'plan.md');
    assert.equal(r.visibleReply, 'leo el plan');
});

test('parseStructuredReply: turno final (sin tool) → reply visible, 0 calls', () => {
    const r = core.parseStructuredReply(
        '{"thought": "listo", "tool": null, "args": null, "reply": "Plan listo: 3 fases."}'
    );
    assert.ok(r);
    assert.equal(r.calls.length, 0);
    assert.equal(r.visibleReply, 'Plan listo: 3 fases.');
});

test('parseStructuredReply: multi-call {calls:[…]}', () => {
    const r = core.parseStructuredReply(
        '{"calls": [{"tool": "read_file", "args": {"path": "a.md"}}, {"tool": "list_dir", "args": {"path": "."}}]}'
    );
    assert.ok(r);
    assert.equal(r.calls.length, 2);
});

test('parseStructuredReply: texto libre → null (fallback al escaneo)', () => {
    assert.equal(core.parseStructuredReply('Voy a leer el archivo y te digo'), null);
    assert.equal(core.parseStructuredReply('{"no-es-protocolo": 1}'), null);
    assert.equal(core.parseStructuredReply(''), null);
});

test('ollamaWantsJson: detecta el protocolo de tools en el system', () => {
    const ol = require(path.join(__dirname, '..', 'out', 'adapters', 'stream', 'ollama.js'));
    assert.equal(typeof ol.ollamaWantsJson, 'function', 'helper exportado');
    assert.equal(
        ol.ollamaWantsJson([{ role: 'system', content: 'REGLAS... TOOL EXECUTION: emite [TOOL_CALL]...' }]),
        true
    );
    assert.equal(ol.ollamaWantsJson([{ role: 'user', content: 'hola' }]), false);
});
