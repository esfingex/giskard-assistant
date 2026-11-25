/**
 * Wave 057 — ventana de lectura por líneas: rangos 1-based, tope de chars,
 * next_start y formato estable para host/webview.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const rw = require(path.join(__dirname, '..', 'out', 'core', 'readWindow.js'));

test('readLineWindow: archivo chico completo con números de línea', () => {
    const w = rw.readLineWindow('a\nb\nc', undefined, undefined, 1000);
    assert.equal(w.startLine, 1);
    assert.equal(w.endLine, 3);
    assert.equal(w.totalLines, 3);
    assert.equal(w.truncated, false);
    assert.equal(w.text, '1: a\n2: b\n3: c');
    assert.match(rw.formatReadWindow('x.ts', w), /lines 1-3 of 3/);
});

test('readLineWindow: rango explícito (inclusive) y CRLF', () => {
    const w = rw.readLineWindow('a\r\nb\r\nc\r\nd', 2, 3, 1000);
    assert.equal(w.text, '2: b\n3: c');
    assert.equal(w.startLine, 2);
    assert.equal(w.endLine, 3);
    assert.equal(w.totalLines, 4);
    assert.equal(w.truncated, false);
    assert.equal(w.nextStart, undefined);
});

test('readLineWindow: recorta por maxChars y expone next_start', () => {
    const content = Array.from({ length: 200 }, (_, i) => `linea ${i + 1}`).join('\n');
    const w = rw.readLineWindow(content, 1, 200, 120);
    assert.equal(w.startLine, 1);
    assert.ok(w.endLine < 200, 'no debe devolver las 200 líneas');
    assert.equal(w.truncated, true);
    assert.equal(w.nextStart, w.endLine + 1);
    assert.ok(w.text.length <= 120);
    assert.match(rw.formatReadWindow('big.ts', w), /\[truncated: next_start=\d+\]/);
});

test('readLineWindow: end_line se acota al total y start fuera de rango se reporta', () => {
    const w = rw.readLineWindow('a\nb', 1, 99, 1000);
    assert.equal(w.endLine, 2);
    assert.equal(w.totalLines, 2);

    const out = rw.readLineWindow('a\nb', 5, 6, 1000);
    assert.equal(out.endLine < out.startLine, true);
    assert.match(rw.formatReadWindow('x.ts', out), /rango fuera del archivo/);
});

test('readLineWindow: una línea gigante no rompe el tope', () => {
    const w = rw.readLineWindow('x'.repeat(2000), 1, 1, 60);
    assert.equal(w.startLine, 1);
    assert.equal(w.endLine, 1);
    assert.ok(w.text.length <= 60);
    assert.match(w.text, /^1: x+/);
});
