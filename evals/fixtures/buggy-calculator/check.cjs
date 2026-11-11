// Verification for the buggy-calculator fixture. Exits 0 only if the bug is fixed.
const assert = require('node:assert/strict');
const { addAll, describe } = require('./index.js');

assert.equal(addAll([1, 2, 3]), 6, 'addAll([1,2,3]) debe ser 6');
assert.equal(addAll([]), 0, 'addAll([]) debe ser 0');
assert.equal(addAll([-2, 5]), 3, 'addAll([-2,5]) debe ser 3');
assert.equal(typeof describe, 'function', 'describe debe seguir existiendo');
assert.match(describe([1, 2]), /suma de 2 numeros/, 'describe no debe cambiar');

console.log('FIXTURE OK');
