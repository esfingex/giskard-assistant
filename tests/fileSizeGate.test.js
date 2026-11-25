/**
 * Wave 060 — ratchet del gate de tamaño: un archivo baselined no puede
 * crecer; uno nuevo >500 falla; el baseline stale se reporta.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const policyPath = path.join(__dirname, '..', 'scripts', 'fileSizePolicy.mjs');

test('wave 060: archivo nuevo >500 sin baseline es violación', async () => {
    const { evaluateFileSizes } = await import(policyPath);
    const result = evaluateFileSizes([{ file: 'src/new.ts', lines: 501 }], {});
    assert.equal(result.violations.length, 1);
    assert.equal(result.violations[0].reason, 'sin baseline');
});

test('wave 060: baselined igual pasa; crecer una línea falla', async () => {
    const { evaluateFileSizes } = await import(policyPath);
    const baseline = { 'src/big.ts': 600 };
    assert.equal(evaluateFileSizes([{ file: 'src/big.ts', lines: 600 }], baseline).violations.length, 0);
    const grown = evaluateFileSizes([{ file: 'src/big.ts', lines: 601 }], baseline);
    assert.equal(grown.violations.length, 1);
    assert.equal(grown.violations[0].reason, 'creció');
});

test('wave 060: >1000 entra en alerta y también viola si no está baselined', async () => {
    const { evaluateFileSizes } = await import(policyPath);
    const result = evaluateFileSizes([{ file: 'src/mono.ts', lines: 1200 }], {});
    assert.equal(result.overAlert.length, 1);
    assert.equal(result.violations.length, 1);
});

test('wave 060: normaliza backslashes y detecta baseline stale', async () => {
    const { evaluateFileSizes } = await import(policyPath);
    const result = evaluateFileSizes(
        [
            { file: 'src\\big.ts', lines: 600 },
            { file: 'src/small.ts', lines: 100 }
        ],
        { 'src/big.ts': 600, 'src/old.ts': 700, 'src/small.ts': 520 }
    );
    assert.equal(result.violations.length, 0);
    assert.deepEqual(result.stale.sort(), ['src/old.ts', 'src/small.ts']);
});
