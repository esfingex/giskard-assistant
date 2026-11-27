/**
 * Wave 114 — hints accionables en el feedback de exec.
 * El agente debe poder reaccionar solo: venv faltante, deps sin instalar,
 * sintaxis rota, PEP 668. Sin spawn real: función pura.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { execErrorHint } = require(path.join(__dirname, '..', 'out', 'core', 'localExec.js'));

test('ModuleNotFoundError → pista con nombre de módulo y venv', () => {
    const out =
        'Traceback (most recent call last):\n  File "<string>", line 1, in <module>\nModuleNotFoundError: No module named \'pdfplumber\'';
    const hint = execErrorHint(out);
    assert.ok(hint, 'debe dar hint');
    assert.ok(hint.includes("'pdfplumber'"));
    assert.ok(hint.includes('.venv/bin/python'));
    assert.ok(hint.includes('uv pip install pdfplumber'));
});

test('SyntaxError → pista de corregir el código (no repetir)', () => {
    const hint = execErrorHint(
        '  File "<string>", line 6\n    First few pages\n          ^^^\nSyntaxError: invalid syntax'
    );
    assert.ok(hint);
    assert.ok(hint.includes('sintaxis'));
    assert.ok(/no lo repitas/i.test(hint));
});

test('IndentationError también cae en la pista de sintaxis', () => {
    assert.ok(execErrorHint('IndentationError: unexpected indent'));
});

test('externally-managed → pista PEP 668 con venv', () => {
    const hint = execErrorHint(
        'error: externally-managed-environment\n✖ This environment is externally managed'
    );
    assert.ok(hint);
    assert.ok(/PEP 668|venv/i.test(hint));
});

test('fallo genérico (grep sin match, código 1) → sin hint inventado', () => {
    assert.equal(execErrorHint('grep: archivo.txt: No such file or directory'), null);
    assert.equal(execErrorHint(''), null);
});
