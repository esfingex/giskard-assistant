/**
 * Cassettes por chat (idea del operador): una cassette = un chat, con sus
 * respuestas en orden. Borrar el chat borra la cassette.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '..');

async function load() {
    return import(pathToFileURL(path.join(root, 'scripts', 'uitest', 'fake-provider.mjs')).href);
}

async function post(port, chatId, body) {
    const res = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Chat-Id': chatId },
        body: JSON.stringify(body)
    });
    return { status: res.status, text: await res.text() };
}

function content(raw) {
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

const msg = (text) => ({ model: 'fake-nim', messages: [{ role: 'user', content: text }] });

test('wave 086: un chat = una cassette, con sus turnos en orden', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'giskard-chat-cassette-'));
    const { createProviderServer } = await load();

    const rec = await createProviderServer({ dir, port: 0, mode: 'record', delayMs: 0 });
    const t1 = await post(rec.port, 'chat-abc123', msg('lee el proyecto'));
    const t2 = await post(rec.port, 'chat-abc123', msg('el archivo dice vademecum_2013.pdf'));
    const t3 = await post(rec.port, 'chat-abc123', msg('OK: el archivo fue escrito'));
    assert.equal(t1.status, 200);
    assert.match(content(t1.text), /list_dir/);
    assert.match(content(t2.text), /write_file/);
    assert.match(content(t3.text), /Listo/);
    await rec.close();

    const file = path.join(dir, 'chat-abc123.json');
    assert.ok(fs.existsSync(file), 'una sola cassette para el chat');
    const cassette = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(cassette.turns.length, 3, 'tres turnos en orden');
    assert.equal(fs.readdirSync(dir).length, 1, 'no crea un archivo por request');

    const rep = await createProviderServer({ dir, port: 0, mode: 'replay', delayMs: 0 });
    const r1 = await post(rep.port, 'chat-abc123', msg('da igual el texto'));
    const r2 = await post(rep.port, 'chat-abc123', msg('da igual el texto'));
    const r3 = await post(rep.port, 'chat-abc123', msg('da igual el texto'));
    assert.equal(content(r1.text), content(t1.text), 'turno 1 igual');
    assert.equal(content(r2.text), content(t2.text), 'turno 2 igual');
    assert.equal(content(r3.text), content(t3.text), 'turno 3 igual');

    const extra = await post(rep.port, 'chat-abc123', msg('turno de mas'));
    assert.equal(extra.status, 409);
    assert.match(extra.text, /agotada/);
    await rep.close();
});

test('wave 086: chats distintos no comparten cassette', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'giskard-chat-cassette-2-'));
    const { createProviderServer } = await load();
    const rec = await createProviderServer({ dir, port: 0, mode: 'record', delayMs: 0 });
    await post(rec.port, 'chat-uno', msg('lee el proyecto'));
    await post(rec.port, 'chat-dos', msg('lee el proyecto'));
    await rec.close();
    assert.deepEqual(fs.readdirSync(dir).sort(), ['chat-dos.json', 'chat-uno.json']);

    const rep = await createProviderServer({ dir, port: 0, mode: 'replay', delayMs: 0 });
    assert.equal((await post(rep.port, 'chat-tres', msg('x'))).status, 409);
    assert.equal((await post(rep.port, 'chat-uno', msg('x'))).status, 200);
    await rep.close();
});
