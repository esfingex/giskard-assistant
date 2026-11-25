/**
 * Wave 067 — binarios: no se mandan al modelo como texto.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { isBinaryPath } = require(path.join(__dirname, '..', 'out', 'core', 'fileKind.js'));

test('wave 067: extensiones binarias conocidas', () => {
    for (const file of [
        'vademecum.pdf',
        'foto.PNG',
        'archivo.zip',
        'audio.mp3',
        'video.mp4',
        'base.sqlite',
        'font.woff2'
    ]) {
        assert.equal(isBinaryPath(file), true, `${file} debe ser binario`);
    }
});

test('wave 067: texto/código sigue permitido', () => {
    for (const file of ['README.md', 'src/app.ts', 'data.json', 'script.py', 'sin-extension']) {
        assert.equal(isBinaryPath(file), false, `${file} no debe ser binario`);
    }
});
