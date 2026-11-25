/**
 * Wave 055 — catálogo OpenCode Models/Go: normalización, filtro por protocolo
 * chat-completions y registro de la ventana real de contexto.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const oc = require(path.join(__dirname, '..', 'out', 'core', 'providers', 'opencodeModels.js'));
const cw = require(path.join(__dirname, '..', 'out', 'core', 'contextWindow.js'));

const payload = {
    data: [
        {
            id: 'wave055-paid',
            type: 'chat',
            limit: { context: 200000, output: 32000 },
            cost: { text: { input: { price: 1 }, output: { price: 2 } } },
            api: { 'chat-completions': { base_url: 'https://opencode.ai/inference/openai/v1' } }
        },
        {
            id: 'wave055-free',
            type: 'chat',
            limit: { context: 1000000, output: 65536 },
            cost: { text: { input: { price: 0 }, output: { price: 0 } } },
            api: { 'chat-completions': {} }
        },
        {
            id: 'wave055-claude',
            type: 'chat',
            limit: { context: 1000000 },
            cost: { text: { input: { price: 10 }, output: { price: 50 } } },
            api: { messages: {} }
        },
        {
            id: 'wave055-gpt',
            type: 'chat',
            limit: { context: 1000000 },
            cost: { text: { input: { price: 1 }, output: { price: 2 } } },
            api: { responses: {} }
        },
        {
            id: 'wave055-decision',
            type: 'decision',
            limit: { context: 64000 },
            cost: { text: { input: { price: 0.04 }, output: { price: 0 } } },
            api: { systemone: {} }
        }
    ]
};

test('modelsUrlFor: deriva /v1/models y /go/v1/models', () => {
    assert.equal(
        oc.modelsUrlFor('https://opencode.ai/inference/openai/v1'),
        'https://opencode.ai/inference/v1/models'
    );
    assert.equal(
        oc.modelsUrlFor('https://opencode.ai/inference/go/openai/v1/'),
        'https://opencode.ai/inference/go/v1/models'
    );
});

test('normalizeOpenCodeModels: solo chat-completions, con contexto y coste', () => {
    const infos = oc.normalizeOpenCodeModels(payload);
    assert.deepEqual(
        infos.map((m) => m.id),
        ['wave055-paid', 'wave055-free']
    );
    assert.equal(infos[0].context, 200000);
    assert.equal(infos[0].output, 32000);
    assert.equal(infos[0].free, false);
    assert.equal(infos[1].context, 1000000);
    assert.equal(infos[1].free, true);
});

test('parseOpenCodeModels: pago excluye free; Go los incluye', () => {
    assert.deepEqual(oc.parseOpenCodeModels(payload), ['wave055-paid']);
    assert.deepEqual(oc.parseOpenCodeModels(payload, { includeFree: true }), [
        'wave055-free',
        'wave055-paid'
    ]);
});

test('parseOpenCodeModels: registra contexto de todos, incluso los free excluidos', () => {
    oc.parseOpenCodeModels(payload);
    assert.equal(cw.getModelMaxContextWindow('wave055-paid'), 200000);
    assert.equal(
        cw.getModelMaxContextWindow('wave055-free'),
        1000000,
        'el free no se ofrece en pago pero su ventana queda lista para OpenCode local'
    );
});

test('normalizeOpenCodeModels: payload inválido no rompe', () => {
    assert.deepEqual(oc.normalizeOpenCodeModels(null), []);
    assert.deepEqual(oc.normalizeOpenCodeModels({ data: 'nope' }), []);
    assert.deepEqual(oc.normalizeOpenCodeModels({ data: [{}] }), []);
});
