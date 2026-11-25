/**
 * Wave 053 — drift guards del ciclo de vida de los streams.
 * Los tests de comportamiento viven en remoteStream.test.js; este archivo
 * evita que un refactor vuelva a dejar readers vivos o la status bar colgada.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('wave 053: los tres backends cancelan el reader', () => {
    for (const file of [
        'src/adapters/stream/remote.ts',
        'src/adapters/stream/ollama.ts',
        'src/adapters/stream/giskardSys.ts'
    ]) {
        const src = read(file);
        assert.match(src, /reader\.cancel\(\)/, `${file} debe cancelar el reader`);
    }
});

test('wave 053: el loop local limpia la status bar en aborted/empty-reply', () => {
    const src = read('src/adapters/agentLoop.ts');
    assert.match(
        src,
        /result\.reason === 'aborted'[\s\S]{0,200}clearAgentActivity\(\)/,
        'aborted/empty-reply debe limpiar la actividad'
    );
    assert.match(
        src,
        /err\.name === 'AbortError'[\s\S]{0,120}clearAgentActivity\(\)/,
        'AbortError debe limpiar la actividad'
    );
});
