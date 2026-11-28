/**
 * Wave 120 — silentComplete: llamada al modelo sin vista.
 * Protocolos: openai-compat, anthropic, ollama (no-stream). Con fetch fake.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { silentComplete } = require(path.join(__dirname, '..', 'out', 'core', 'silentComplete.js'));

const MSGS = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'hola' }
];

function fakeFetch(status, jsonBody) {
    return async (url, init) => ({
        ok: status < 400,
        status,
        text: async () => JSON.stringify(jsonBody),
        json: async () => jsonBody
    });
}

test('openai-compat no-stream → choices[0].message.content', async () => {
    let captured;
    const out = await silentComplete(MSGS, { baseUrl: 'https://api.x.cl/v1', tag: 'openai' }, 'm-1', {
        fetchImpl: async (url, init) => {
            captured = { url, body: JSON.parse(init.body) };
            return fakeFetch(200, { choices: [{ message: { content: 'hola desde openai' } }] })(url, init);
        }
    });
    assert.equal(out, 'hola desde openai');
    assert.equal(captured.body.stream, false);
    assert.equal(captured.body.model, 'm-1');
});

test('anthropic no-stream → content[].text concatenado + system fuera', async () => {
    let captured;
    const out = await silentComplete(
        MSGS,
        { baseUrl: 'https://api.anthropic.com', tag: 'anthropic' },
        'claude-x',
        {
            fetchImpl: async (url, init) => {
                captured = { url, body: JSON.parse(init.body) };
                return fakeFetch(200, {
                    content: [
                        { type: 'text', text: 'hola ' },
                        { type: 'text', text: 'anthropic' }
                    ]
                })(url, init);
            }
        }
    );
    assert.equal(out, 'hola anthropic');
    assert.equal(captured.body.system, 'sys');
    assert.ok(!captured.body.messages.some((m) => m.role === 'system'));
});

test('ollama: POST /api/chat no-stream → message.content', async () => {
    let captured;
    const out = await silentComplete(
        MSGS,
        { baseUrl: 'http://localhost:11434/v1', tag: 'ollama' },
        'qwen3-coder:30b',
        {
            fetchImpl: async (url, init) => {
                captured = { url, body: JSON.parse(init.body) };
                return fakeFetch(200, { message: { content: 'hola ollama' } })(url, init);
            }
        }
    );
    assert.equal(out, 'hola ollama');
    assert.ok(captured.url.includes(':11434/api/chat'));
    assert.equal(captured.body.stream, false);
});

test('error del proveedor → throw con el mensaje (feedback al consumidor)', async () => {
    await assert.rejects(
        () =>
            silentComplete(MSGS, { baseUrl: 'https://api.x.cl/v1' }, 'm', {
                fetchImpl: fakeFetch(502, { error: { message: 'modelo muerto' } })
            }),
        /modelo muerto/
    );
});
