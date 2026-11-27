/**
 * Wave 033 — semántica de edit_file (core/textEdits.ts): old_text exacto,
 * 0/N ocurrencias son error honesto con recuento, replaceAll opt-in.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const te = require(path.join(__dirname, '..', 'out', 'core', 'textEdits.js'));

const SOURCE = [
    'export function a() {',
    '    return 1;',
    '}',
    '',
    'export function b() {',
    '    return 1;',
    '}'
].join('\n');

test('reemplazo único: exacto byte a byte (indentación incluida)', () => {
    const res = te.applyTextReplacement(SOURCE, 'export function a() {', 'export function aX() {');
    assert.equal(res.ok, true);
    assert.equal(res.occurrences, 1);
    assert.ok(res.newContent.includes('export function aX() {'));
    assert.ok(res.newContent.includes('export function b() {'), 'el resto queda intacto');
});

test('0 ocurrencias: error que explica el byte-match (regex-style no matchea)', () => {
    const res = te.applyTextReplacement(SOURCE, 'return 1;   // con dos espacios extra', 'x');
    assert.equal(res.ok, false);
    assert.equal(res.occurrences, 0);
    assert.match(res.error, /NO se encontró/);
    assert.equal(res.newContent, SOURCE, 'sin toques al archivo');
});

test('N>1 ocurrencias sin replaceAll: error con el recuento (la trampa de b() vs a())', () => {
    const res = te.applyTextReplacement(SOURCE, '    return 1;', '    return 42;');
    assert.equal(res.ok, false);
    assert.equal(res.occurrences, 2);
    assert.match(res.error, /2 veces.*replaceAll: true/);
});

test('replaceAll=true reemplaza todas y devuelve el recuento', () => {
    const res = te.applyTextReplacement(SOURCE, '    return 1;', '    return 42;', true);
    assert.equal(res.ok, true);
    assert.equal(res.occurrences, 2);
    assert.equal(res.newContent.split('return 42;').length - 1, 2);
});

test('old_text === new_text: noop honesto, no "éxito fantasma"', () => {
    const res = te.applyTextReplacement(SOURCE, '    return 1;', '    return 1;');
    assert.equal(res.ok, false);
    assert.match(res.error, /noop/);
});

test('old_text vacío: error sin tocar nada', () => {
    const res = te.applyTextReplacement(SOURCE, '', 'x');
    assert.equal(res.ok, false);
    assert.match(res.error, /old_text vacío/);
});
