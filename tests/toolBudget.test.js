/**
 * Wave 023 — el límite del bucle de tools es la ventana de tokens, no un
 * número fijo de rondas ni topes de caracteres. Tests del cálculo de
 * presupuesto y de la paridad del estimador JS/TS.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const tb = require('../out/core/toolBudget.js');
const cw = require('../out/core/contextWindow.js');

test('constantes wave 023: 24 rondas por defecto, tope 50, 16k iniciales', () => {
    assert.equal(tb.DEFAULT_MAX_TOOL_ROUNDS, 24);
    assert.equal(tb.MAX_TOOL_ROUNDS_LIMIT, 50);
    assert.equal(tb.DEFAULT_TOOL_CONTEXT_TOKENS, 16000);
});

test('clampToolRounds: default ante basura, rango [1, 50]', () => {
    assert.equal(tb.clampToolRounds(undefined), 24);
    assert.equal(tb.clampToolRounds(0), 24);
    assert.equal(tb.clampToolRounds(-7), 24);
    assert.equal(tb.clampToolRounds('abc'), 24);
    assert.equal(tb.clampToolRounds(1), 1);
    assert.equal(tb.clampToolRounds('7'), 7);
    assert.equal(tb.clampToolRounds(3.9), 3);
    assert.equal(tb.clampToolRounds(500), 50);
});

test('toolContextShare: remoto conserva historial (35%), giskard-sys no (75%)', () => {
    assert.equal(tb.toolContextShare(true), 0.35);
    assert.equal(tb.toolContextShare(false), 0.75);
});

test('resolveToolContextTokens: automático remoto = 35% del prompt disponible', () => {
    const maxCtx = cw.getModelMaxContextWindow('modelo-remoto-desconocido');
    const prompt = cw.promptTokenBudget(maxCtx, cw.outputTokenBudget(maxCtx));
    assert.equal(tb.resolveToolContextTokens('modelo-remoto-desconocido', undefined, 0.35), Math.floor(prompt * 0.35));
    assert.ok(tb.resolveToolContextTokens('modelo-remoto-desconocido', undefined, 0.35) > 40000);
});

test('resolveToolContextTokens: giskard-sys (sin historial) usa 75%', () => {
    const expected = tb.resolveToolContextTokens('local:llama', undefined, 0.75);
    const remote = tb.resolveToolContextTokens('local:llama', undefined, 0.35);
    assert.ok(expected > remote * 2, 'el modo stateless debe aprovechar más la ventana');
    // local: 32768 -> prompt 27034 -> 75% = 20275
    assert.equal(expected, 20275);
});

test('resolveToolContextTokens: override absoluto manda, acotado al 90% del prompt', () => {
    assert.equal(tb.resolveToolContextTokens('modelo-remoto', undefined, 0.35, 5000), 5000);

    const maxCtx = cw.getModelMaxContextWindow('modelo-remoto');
    const prompt = cw.promptTokenBudget(maxCtx, cw.outputTokenBudget(maxCtx));
    assert.equal(
        tb.resolveToolContextTokens('modelo-remoto', undefined, 0.35, 200000),
        Math.floor(prompt * 0.9)
    );
    // 0 / inválido = automático
    assert.equal(
        tb.resolveToolContextTokens('modelo-remoto', undefined, 0.35, 0),
        tb.resolveToolContextTokens('modelo-remoto', undefined, 0.35)
    );
});

test('resolveToolContextTokens: modelos pequeños no bajan de 768 tokens', () => {
    cw.setModelContextWindow('tiny-model', 1024);
    const auto = tb.resolveToolContextTokens('tiny-model', undefined, 0.35);
    assert.ok(auto >= 768, `auto=${auto}`);
    const override = tb.resolveToolContextTokens('tiny-model', undefined, 0.35, 10);
    assert.ok(override >= 512, `override=${override}`);
});

test('estimador JS del webview = estimador TS del host', () => {
    const sandbox = { acquireVsCodeApi: () => ({ postMessage: () => {} }), console };
    vm.createContext(sandbox);
    vm.runInContext(
        fs.readFileSync(path.join(__dirname, '..', 'media', 'chatUtils.js'), 'utf8'),
        sandbox
    );

    const samples = [
        '',
        'hola',
        'const x = 1; // código en inglés',
        'La niñez española añadió más años; ¿qué pasó?',
        'x'.repeat(10000)
    ];
    for (const text of samples) {
        const js = vm.runInContext('estimateTokens(' + JSON.stringify(text) + ')', sandbox);
        assert.equal(js, cw.estimateTokens(text), `drift en ${JSON.stringify(text.slice(0, 20))}`);
    }
});
