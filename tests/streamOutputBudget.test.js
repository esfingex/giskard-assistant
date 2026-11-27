/**
 * Wave 032 — presupuesto de salida para requests de generación.
 * El default combinado de ModelSettings (numPredict 4096) amputaba las
 * respuestas de modelos grandes: streamOutputBudget escala por ventana y
 * el override del operador solo manda si pidió MÁS que el default.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const cw = require(path.join(__dirname, '..', 'out', 'core', 'contextWindow.js'));

test('ventana 128k: default 16384 (no 4096) — el 550B ya no amputa el informe', () => {
    cw.setModelContextWindow('nemotron-ultra-test', 128000);
    assert.equal(cw.streamOutputBudget(128000), 16384);
    assert.equal(
        cw.streamOutputBudget(128000, 4096),
        16384,
        'el default combinado NO es decisión del operador'
    );
});

test('ventanas chicas: escala 8192 (16k+) y cap mitad-de-ventana domina en 4k/2k', () => {
    assert.equal(cw.streamOutputBudget(32768), 8192);
    assert.equal(cw.streamOutputBudget(8192), 4096, 'cap = 50% de 8k');
    assert.equal(cw.streamOutputBudget(2048), 1024, 'cap = 50% de 2k');
    assert.equal(cw.streamOutputBudget(4096), 2048, 'cap = 50% de 4k domina sobre byWindow');
});

test('override explícito > default: se respeta, acotado al cap', () => {
    assert.equal(cw.streamOutputBudget(128000, 6144), 6144, 'el operador pidió 6144 → 6144');
    assert.equal(
        cw.streamOutputBudget(128000, 99000),
        16384,
        'clamp al cap (50% de 256k → 128k… cap 16k para 128k)'
    );
    cw.setModelContextWindow('small-override-test', 8192);
    assert.equal(cw.streamOutputBudget(8192, 6000), 4096, 'override clamp al cap de ventana (4096)');
});

test('requested 0/negativo cae al default por ventana (semántica ||)', () => {
    assert.equal(cw.streamOutputBudget(128000, 0), 16384);
    assert.equal(cw.streamOutputBudget(32768, -1), 8192);
});
