/**
 * Wave 029 — paridad del presupuesto unificado (core/agentBudget.ts).
 * El loop budget debe ser BIT-IDENTICO a la formula pre-refactor
 * (`numCtx = min(overrides.numCtx || modelMax, 32768)`, ...) para los
 * mismos inputs; los defaults numPredict los trae cada adapter.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ab = require(path.join(__dirname, '..', 'out', 'core', 'agentBudget.js'));
const cw = require(path.join(__dirname, '..', 'out', 'core', 'contextWindow.js'));

/** Formula PRE-refactor, escrita literal (la que vivia en agentLoop/agentManager). */
function oldFormula(model, overrides, defaultNumPredict) {
    const numCtx = Math.min((overrides && overrides.numCtx) || cw.getModelMaxContextWindow(model), 32768);
    const predictBudget = Math.min(
        (overrides && overrides.numPredict) || defaultNumPredict,
        Math.max(512, numCtx - 2048)
    );
    const margin = Math.min(2000, Math.max(256, Math.floor(numCtx * 0.05)));
    return { numCtx, predictBudget, margin, inputBudget: Math.max(1024, numCtx - predictBudget - margin) };
}

const CASES = [
    ['modelo-desconocido', {}, 8192],
    ['modelo-desconocido', { numPredict: 4096 }, 8192],
    ['modelo-desconocido', {}, 4096],
    ['local:llama3', { numCtx: 8192, numPredict: 512 }, 8192],
    ['openai/gpt-x', { numCtx: 0, numPredict: 0 }, 4096],
    ['', { numCtx: 16400, numPredict: 2048 }, 8192]
];

test('paridad: budget identico a la formula pre-refactor en todos los casos', () => {
    for (const [model, overrides, defaultNumPredict] of CASES) {
        const expected = oldFormula(model, overrides, defaultNumPredict);
        const got = ab.calculateLoopBudget(model, overrides, defaultNumPredict);
        assert.deepStrictEqual(got, {
            numCtx: expected.numCtx,
            predictBudget: expected.predictBudget,
            margin: expected.margin,
            inputBudget: expected.inputBudget
        }, `paridad fallida para ${model} ${JSON.stringify(overrides)} default=${defaultNumPredict}`);
    }
});

test('cap 32768: la ventana de 128k del remoto se acota en el bucle', () => {
    const budget = ab.calculateLoopBudget('modelo-remoto-128k', { numPredict: 4096 }, 4096);
    assert.equal(budget.numCtx, ab.LOOP_NUM_CTX_CAP);
    assert.equal(budget.margin, Math.floor(32768 * 0.05));
    assert.equal(budget.predictBudget, 4096);
    assert.equal(budget.inputBudget, 32768 - 4096 - Math.floor(32768 * 0.05));
});

test('ventana chica: el predict se ajusta a la mitad de la ventana y el budget no se vuelve negativo', () => {
    cw.setModelContextWindow('tiny-model', 4096);
    const budget = ab.calculateLoopBudget('tiny-model', {}, 8192);
    const expected = oldFormula('tiny-model', {}, 8192);
    assert.deepStrictEqual(budget, expected);
    assert.ok(budget.inputBudget >= 1024);
    assert.ok(budget.predictBudget > 0 && budget.predictBudget < 4096);
});

test('los dos callers documentan sus defaults (chat 8192 / manager 4096)', () => {
    const chat = ab.calculateLoopBudget('modelo-a', {}, 8192);
    const manager = ab.calculateLoopBudget('modelo-a', {}, 4096);
    assert.notEqual(chat.predictBudget, manager.predictBudget);
    assert.match(require('node:fs').readFileSync(path.join(__dirname, '..', 'src', 'adapters', 'agentLoop.ts'), 'utf8'), /calculateLoopBudget\(\s*model,\s*\{[^}]*\},\s*8192\s*\)/m);
    assert.match(require('node:fs').readFileSync(path.join(__dirname, '..', 'src', 'adapters', 'agentManager.ts'), 'utf8'), /calculateLoopBudget\(\s*run\.model,\s*\{[^}]*\},\s*4096\s*\)/m);
});

test('no queda formula duplicada fuera del core', () => {
    const fs = require('node:fs');
    const loop = fs.readFileSync(path.join(__dirname, '..', 'src', 'adapters', 'agentLoop.ts'), 'utf8');
    const manager = fs.readFileSync(path.join(__dirname, '..', 'src', 'adapters', 'agentManager.ts'), 'utf8');
    assert.ok(!/numCtx \* 0\.05/.test(loop), 'agentLoop ya no calcula el margen');
    assert.ok(!/numCtx \* 0\.05/.test(manager), 'agentManager ya no calcula el margen');
    assert.ok(!/configService/.test(loop) && !/configService/.test(manager), 'el modulo fantasma no existio');
});
