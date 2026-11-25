/**
 * Wave 104 — formato/conteo de diagnósticos (core/diagnostics.ts).
 * El chequeo del agente prefiere los diagnósticos del editor; el comando del
 * proyecto es fallback. Este módulo no depende de vscode.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const d = require(path.join(__dirname, '..', 'out', 'core', 'diagnostics.js'));

const items = [
    {
        file: 'stats.mjs',
        line: 5,
        column: 12,
        severity: 'error',
        message: "Cannot find name 'x'",
        source: 'ts'
    },
    { file: 'stats.mjs', line: 7, column: 1, severity: 'warning', message: 'unused var', source: 'eslint' },
    { file: 'otro.py', line: 1, column: 1, severity: 'hint', message: 'sugerencia' }
];

test('wave 104: formato archivo:línea:columna SEVERIDAD mensaje (fuente)', () => {
    assert.equal(d.formatDiagnostic(items[0]), "stats.mjs:5:12 ERROR Cannot find name 'x' (ts)");
    assert.equal(d.formatDiagnostic(items[2]), 'otro.py:1:1 HINT sugerencia');
});

test('wave 104: sólo los errores bloquean; warnings se informan', () => {
    assert.equal(d.onlyErrors(items).length, 1);
    assert.deepEqual(d.countBySeverity(items), { errors: 1, warnings: 1 });
    assert.equal(d.summarize(items), '1 error(es) · 1 warning(s)');
    assert.equal(d.summarize([]), 'sin diagnósticos');
});

test('wave 104: el texto se recorta (no inunda el contexto)', () => {
    const many = Array.from({ length: 50 }, (_, i) => ({
        file: 'a.mjs',
        line: i + 1,
        column: 1,
        severity: 'error',
        message: 'e' + i
    }));
    const text = d.formatDiagnostics(many, 3);
    assert.equal(text.split('\n').length, 3);
    assert.match(text, /a\.mjs:1:1/);
    assert.doesNotMatch(text, /a\.mjs:4:1/);
});
