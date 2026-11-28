/**
 * Wave 128 — ruteo automático de Python al venv + rechazo de inline aplanado.
 * La disciplina no se enseña, se automatiza (visto en vivo: nemotron-550b
 * leyó AGENTS.md en voz alta y llamó python3 pelado con fitz igual).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { routePython } = require(path.join(__dirname, '..', 'out', 'core', 'localExec.js'));

function mkWs(withVenv = true) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'giskard-rp-'));
    if (withVenv) {
        fs.mkdirSync(path.join(root, '.venv', 'bin'), { recursive: true });
        fs.writeFileSync(path.join(root, '.venv', 'bin', 'python3'), '#!/bin/sh\n');
        fs.chmodSync(path.join(root, '.venv', 'bin', 'python3'), 0o755);
    }
    return root;
}

test('python3 pelado + venv existente → re-enrutado al venv', () => {
    const root = mkWs(true);
    const r = routePython('python3', ['scratch/x.py'], root);
    assert.equal(r.argv[0], path.join(root, '.venv/bin/python3'));
    assert.deepEqual(r.argv.slice(1), ['scratch/x.py']);
    assert.ok(r.notice?.includes('wave 128'));
});

test('sin venv → tal cual (sin error)', () => {
    const root = mkWs(false);
    const r = routePython('python3', ['x.py'], root);
    assert.equal(r.argv[0], 'python3');
    assert.ok(!r.error);
});

test('inline con bloques aplanados → RECHAZADO con instrucción de archivo', () => {
    const root = mkWs(true);
    const code =
        "import fitz\ndoc = fitz.open('x.pdf')\nfor i in range(5):\ntext = page.get_text()\nprint(text)";
    const r = routePython('python3', ['-c', code], root);
    assert.ok(r.error, 'debe rechazar');
    assert.ok(r.error.includes('write_file'));
    assert.ok(r.error.includes('.venv/bin/python'));
    assert.equal(r.argv.length, 0);
});

test('inline SIN bloques (expresión simple) pasa sin rechazo', () => {
    const root = mkWs(true);
    const r = routePython('python3', ['-c', 'import pdfplumber; print(pdfplumber.__version__)'], root);
    assert.ok(!r.error);
    assert.equal(r.argv[0], path.join(root, '.venv/bin/python3'));
});

test('código bien indentado NO se rechaza (falso positivo cero)', () => {
    const root = mkWs(true);
    const code = 'with pdfplumber.open("x.pdf") as pdf:\n    print(len(pdf.pages))';
    const r = routePython('python3', ['-c', code], root);
    assert.ok(!r.error, 'el código indentado debe pasar');
    assert.equal(r.argv[0], path.join(root, '.venv/bin/python3'));
});
