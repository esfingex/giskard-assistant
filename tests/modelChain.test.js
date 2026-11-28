/** Wave 122 — cadena de fallback de modelos: parseo y siguiente vivo. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const mc = require(path.join(__dirname, '..', 'out', 'core', 'modelChain.js'));

test('parseChain: espacios y vacíos fuera', () => {
    assert.deepEqual(mc.parseChain(' a , b ,, c '), ['a', 'b', 'c']);
    assert.deepEqual(mc.parseChain(''), []);
    assert.deepEqual(mc.parseChain(undefined), []);
});

test('nextInChain: salta el fallado y los unavailable', () => {
    const chain = ['m1', 'm2', 'm3'];
    assert.equal(mc.nextInChain(chain, 'm1'), 'm2');
    assert.equal(mc.nextInChain(chain, 'm3'), 'm1'); // wrap: el primero que no falló
    assert.equal(
        mc.nextInChain(chain, 'm1', (m) => m === 'm2'),
        'm3'
    );
    assert.equal(mc.nextInChain(['m1'], 'm1'), null); // cadena agotada
});

test('nextInChain: cadena vacía → null (sin fallback configurado)', () => {
    assert.equal(mc.nextInChain([], 'm1'), null);
});
