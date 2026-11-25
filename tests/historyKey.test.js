/**
 * Wave 038 — clave de historial (core/chatHistory.ts):
 * - isolate=false → la pestaña pura (continuidad, byte-idéntico a pre-wave)
 * - isolate=true  → pestaña::modelo::proveedor (sin handoff cruzado)
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const h = require(path.join(__dirname, '..', 'out', 'core', 'chatHistory.js'));

test('isolate=false: continuidad por pestaña, byte-idéntico a pre-wave', () => {
    assert.equal(h.buildTabHistoryKey('tab-1', 'deepseek/x', 'nvidia', false), 'tab-1');
    assert.equal(h.buildTabHistoryKey(undefined, 'deepseek/x', 'nvidia', false), '_main');
    assert.equal(h.buildTabHistoryKey('', 'deepseek/x', undefined, false), '_main');
});

test('isolate=true: compuesto pestaña::modelo::proveedor normalizado', () => {
    assert.equal(
        h.buildTabHistoryKey('tab-1', 'DeepSeek/X', 'NVIDIA ', true),
        'tab-1::deepseek/x::nvidia'
    );
    assert.equal(
        h.buildTabHistoryKey('tab-1', 'deepseek/x', 'nvidia', true),
        'tab-1::deepseek/x::nvidia',
        'mismo modelo+empresa = misma clave (estable entre turnos)'
    );
});

test('isolate=true: misma empresa (modelo distinto) y misma empresa (empresa distinta) separan', () => {
    const a = h.buildTabHistoryKey('tab-1', 'modelo-A', 'nvidia', true);
    const b = h.buildTabHistoryKey('tab-1', 'modelo-B', 'nvidia', true);
    const c = h.buildTabHistoryKey('tab-1', 'modelo-A', 'deepseek', true);
    assert.notEqual(a, b, 'modelo distinto → hilo propio');
    assert.notEqual(a, c, 'empresa distinta → hilo propio');
});

test('isolate=true sin datos: fallbacks sanos (unknown), nunca clave vacía', () => {
    assert.equal(h.buildTabHistoryKey(undefined, undefined, undefined, true), '_main::unknown::unknown');
    assert.equal(h.buildTabHistoryKey('tab-1', '', '', true), 'tab-1::unknown::unknown');
});

test('resolveHistoryKey: la clave aislada manda y el abort no cae a tabId (wave 053)', () => {
    // Con isolateHistoryByModel, el turno guarda/lee con la clave compuesta.
    assert.equal(h.resolveHistoryKey('tab-1::modelo::proveedor', 'tab-1'), 'tab-1::modelo::proveedor');
    // Sin clave explícita, continuidad por pestaña (comportamiento histórico).
    assert.equal(h.resolveHistoryKey(undefined, 'tab-1'), 'tab-1');
    assert.equal(h.resolveHistoryKey('', 'tab-1'), 'tab-1');
    // Sin nada: clave base, nunca vacía.
    assert.equal(h.resolveHistoryKey(undefined, undefined), '_main');
    assert.equal(h.resolveHistoryKey('   ', '  '), '_main');
});
