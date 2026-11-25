/**
 * Cassettes de proveedor (patrón @opencode/http-recorder): grabar una vez,
 * reproducir determinista y FALLAR si cambió el request.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '..');
const mods = path.join(root, 'scripts', 'uitest');

async function load(name) {
    return import(pathToFileURL(path.join(mods, name)).href);
}

async function post(port, body) {
    const res = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
    });
    return { status: res.status, text: await res.text() };
}

function sseContent(raw) {
    return raw
        .split('\n')
        .filter((l) => l.startsWith('data: ') && !l.includes('[DONE]'))
        .map((l) => {
            try {
                return JSON.parse(l.slice(6)).choices[0].delta.content || '';
            } catch {
                return '';
            }
        })
        .join('');
}

test('wave 085: graba, reproduce igual y detecta un request distinto', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'giskard-cassettes-'));
    const { createProviderServer } = await load('fake-provider.mjs');
    const body = {
        model: 'fake-nim',
        messages: [
            { role: 'system', content: '[Proyecto Activo VSCode: demo] TOOL_CALL...' },
            { role: 'user', content: 'lee este proyecto y genera un python' }
        ]
    };

    const rec = await createProviderServer({ dir, port: 0, mode: 'record', delayMs: 0 });
    const first = await post(rec.port, body);
    assert.equal(first.status, 200);
    assert.match(sseContent(first.text), /list_dir/);
    assert.equal(rec.cassettes.length, 1, 'grabó un cassette');
    await rec.close();

    const files = fs.readdirSync(dir);
    assert.equal(files.length, 1);

    const rep = await createProviderServer({ dir, port: 0, mode: 'replay', delayMs: 0 });
    const second = await post(rep.port, body);
    assert.equal(second.status, 200);
    assert.equal(sseContent(second.text), sseContent(first.text), 'replay idéntico');

    const changed = {
        model: 'fake-nim',
        messages: [
            { role: 'system', content: '[Proyecto Activo VSCode: demo] OTRO PROMPT' },
            { role: 'user', content: 'lee este proyecto y genera un python' }
        ]
    };
    const third = await post(rep.port, changed);
    assert.equal(third.status, 409, 'un prompt distinto no pasa en silencio');
    assert.match(third.text, /cassette no encontrada|cambió el request/);
    await rep.close();
});

test('wave 085: modo lenient ignora el hash pero respeta mustContain', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'giskard-cassettes-lenient-'));
    const { createProviderServer } = await load('fake-provider.mjs');
    const body = {
        model: 'fake-nim',
        messages: [{ role: 'system', content: '[Proyecto Activo VSCode: demo]' }]
    };
    const rec = await createProviderServer({ dir, port: 0, mode: 'record', delayMs: 0 });
    await post(rec.port, body);
    await rec.close();

    const rep = await createProviderServer({ dir, port: 0, mode: 'replay', lenient: true, delayMs: 0 });
    const other = {
        model: 'fake-nim',
        messages: [{ role: 'system', content: '[Proyecto Activo VSCode: demo] texto nuevo' }]
    };
    assert.equal((await post(rep.port, other)).status, 200, 'lenient acepta el cambio de prompt');

    const missing = { model: 'fake-nim', messages: [{ role: 'system', content: 'sin contexto' }] };
    assert.equal((await post(rep.port, missing)).status, 409, 'sin mustContain sigue fallando');
    await rep.close();
});
