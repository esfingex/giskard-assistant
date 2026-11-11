// Verification for the greeter fixture: both greetings need the comma.
const assert = require('node:assert/strict');
const { greet, farewell } = require('./util.js');

assert.equal(greet('Ana'), 'Hola, Ana');
assert.equal(farewell('Ana'), 'Hola, Ana');

console.log('FIXTURE OK');
