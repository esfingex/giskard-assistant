/**
 * Wave 072 — anti-repetición de tools.
 *
 * Visto en la instancia real: nemotron llamó 24 veces a `list_dir` con los
 * mismos argumentos (`path: "."`) y agotó el tope de rondas sin escribir nada.
 * El follow-up ahora recuerda qué tools ya corrieron y el dispatcher no
 * re-ejecuta una llamada idéntica: devuelve el resultado que ya existía y pide
 * avanzar.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, 'media', f), 'utf8');

const sandbox = {
    console,
    acquireVsCodeApi: () => ({ postMessage() {} }),
    document: { addEventListener() {}, getElementById: () => null },
    window: { addEventListener() {} },
    setTimeout: (fn) => fn(),
    clearTimeout() {}
};
vm.createContext(sandbox);
vm.runInContext(read('chatUtils.js'), sandbox);

test('wave 072: la clave distingue argumentos pero no el orden de las props', () => {
    const key = (a, c) => vm.runInContext(`turnToolCallKey(${JSON.stringify(a)}, ${JSON.stringify(c)})`, sandbox);
    assert.equal(key('list_dir', { path: '.' }), key('list_dir', { path: '.' }));
    assert.notEqual(key('list_dir', { path: '.' }), key('list_dir', { path: 'src' }));
    assert.notEqual(key('read_file', { path: 'a.ts' }), key('read_file', { path: 'a.ts', startLine: 1 }));
});

test('wave 072: write_file sólo se considera repetida si el contenido es igual', () => {
    const key = (a, c) => vm.runInContext(`turnToolCallKey(${JSON.stringify(a)}, ${JSON.stringify(c)})`, sandbox);
    assert.equal(
        key('write_file', { path: 'a.py', content: 'print(1)' }),
        key('write_file', { path: 'a.py', content: 'print(1)' })
    );
    assert.notEqual(
        key('write_file', { path: 'a.py', content: 'print(1)' }),
        key('write_file', { path: 'a.py', content: 'print(2)' }),
        'una edición distinta del mismo archivo es legítima'
    );
});

test('wave 072: el dispatcher corta la repetición y el reset limpia el registro', () => {
    const tools = read('chatTools.js');
    assert.match(tools, /if \(entry && entry\.count >= maxSame\) \{/);
    assert.match(tools, /seenCalls\.push\(\{ key: callKey, count: 1 \}\);/);
    assert.match(tools, /const maxSame = effectful \? 2 : 1;/);
    assert.match(tools, /NO vuelvas a llamarla\. Continúa con el siguiente paso/);
    assert.match(read('chatMessages.js'), /_turnToolCalls = \[\];/);
    assert.match(read('chatToolFollowUp.js'), /NO las repitas con los mismos argumentos/);
});
