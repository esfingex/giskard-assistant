/**
 * Wave 056 — delegación a OpenCode local (free models).
 * Servicio y fetch inyectados: se ejercita el flujo HTTP real (sesión,
 * prompt, wait, mensajes, borrado) sin tocar la red ni el OpenCode del user.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const d = require(path.join(__dirname, '..', 'out', 'core', 'opencodeDelegation.js'));

const service = { url: 'http://127.0.0.1:49374', password: 'test-password' };

function json(body, status = 200) {
    return {
        ok: status < 400,
        status,
        statusText: status < 400 ? 'OK' : 'ERROR',
        text: async () => JSON.stringify(body)
    };
}

function makeFetch(state) {
    return async (url, init = {}) => {
        const u = String(url);
        const method = String(init.method || 'GET').toUpperCase();
        const body = init.body ? JSON.parse(String(init.body)) : null;
        state.calls.push({ url: u, method, body, headers: init.headers || {} });

        if (u.endsWith('/api/model') && method === 'GET') {
            return json({
                data: [
                    {
                        id: 'beam-free',
                        modelID: 'beam-free',
                        providerID: 'opencode',
                        type: 'chat',
                        enabled: true
                    },
                    {
                        id: 'beam-free',
                        modelID: 'beam-free',
                        providerID: 'opencode-go',
                        type: 'chat',
                        enabled: true
                    }
                ]
            });
        }
        if (u.endsWith('/api/model/default') && method === 'GET') {
            return json({
                data: {
                    id: 'hungry-free',
                    modelID: 'hungry-free',
                    providerID: 'opencode-go',
                    type: 'chat',
                    enabled: true
                }
            });
        }
        if (u.endsWith('/api/session') && method === 'POST') {
            return json({ data: { id: 'ses_test' } });
        }
        if (u.includes('/api/session/ses_test/prompt') && method === 'POST') {
            return json({ data: {} });
        }
        if (u.includes('/api/experimental/session/ses_test/wait') && method === 'POST') {
            if (state.waitAbort) {
                const err = new Error('Aborted');
                err.name = 'AbortError';
                throw err;
            }
            return json({});
        }
        if (u.includes('/api/session/ses_test/message') && method === 'GET') {
            return json({
                data: [
                    {
                        type: 'assistant',
                        content: [
                            { type: 'reasoning', text: 'pienso' },
                            { type: 'text', text: 'hallazgo concreto' }
                        ],
                        cost: 0
                    }
                ]
            });
        }
        if (u.includes('/api/session/ses_test/interrupt') && method === 'POST') {
            return json({});
        }
        if (u.endsWith('/api/session/ses_test') && method === 'DELETE') {
            return json({});
        }
        return json({ error: `unexpected ${method} ${u}` }, 404);
    };
}

test('wave 056: parseServiceFile solo acepta loopback con password', () => {
    assert.deepEqual(d.parseServiceFile({ url: 'http://127.0.0.1:49374', password: 'x' }), {
        url: 'http://127.0.0.1:49374',
        password: 'x'
    });
    assert.equal(d.parseServiceFile({ url: 'https://evil.example', password: 'x' }), null);
    assert.equal(d.parseServiceFile({ url: 'http://127.0.0.1:1' }), null);
    assert.equal(d.parseServiceFile(null), null);
});

test('wave 056: flujo completo con modelo explícito, read-only y borrado', async () => {
    const state = { calls: [] };
    const result = await d.delegateToOpenCode(
        {
            prompt: 'Revisá cómo se autentica el chat',
            directory: '/tmp/opencode/delegation-probe',
            model: 'beam-free'
        },
        { service, fetchImpl: makeFetch(state) }
    );

    assert.equal(result.ok, true);
    assert.equal(result.text, 'hallazgo concreto');
    assert.equal(result.model, 'opencode-go/beam-free');
    assert.equal(result.cost, 0);

    const create = state.calls.find((c) => c.method === 'POST' && c.url.endsWith('/api/session'));
    assert.equal(create.body.agent, 'explore');
    assert.deepEqual(create.body.model, { id: 'beam-free', providerID: 'opencode-go' });
    assert.deepEqual(create.body.location, { directory: '/tmp/opencode/delegation-probe' });
    for (const action of ['shell', 'edit', 'write', 'external_directory']) {
        assert.ok(
            create.body.permissions.some(
                (p) => p.action === action && p.resource === '*' && p.effect === 'deny'
            ),
            `${action} debe estar denegado`
        );
    }
    assert.match(String(create.headers.Authorization), /^Basic /);

    assert.ok(
        state.calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/api/session/ses_test')),
        'la sesión debe borrarse'
    );
});

test('wave 056: sin modelo explícito usa el default y no manda model ref', async () => {
    const state = { calls: [] };
    const result = await d.delegateToOpenCode(
        { prompt: 'Hola', directory: '/tmp/opencode/delegation-probe' },
        { service, fetchImpl: makeFetch(state) }
    );

    assert.equal(result.ok, true);
    assert.equal(result.model, 'opencode-go/hungry-free');
    const create = state.calls.find((c) => c.method === 'POST' && c.url.endsWith('/api/session'));
    assert.equal(Object.prototype.hasOwnProperty.call(create.body, 'model'), false);
});

test('wave 056: timeout interrumpe, borra y no devuelve texto', async () => {
    const state = { calls: [], waitAbort: true };
    const result = await d.delegateToOpenCode(
        { prompt: 'Tarea que se cuelga', directory: '/tmp/opencode/delegation-probe' },
        { service, fetchImpl: makeFetch(state) }
    );

    assert.equal(result.ok, false);
    assert.match(result.error, /Timeout de delegación/);
    assert.ok(state.calls.some((c) => c.url.includes('/interrupt')));
    assert.ok(state.calls.some((c) => c.method === 'DELETE'));
});

test('wave 056: servicio ausente devuelve error accionable', async () => {
    const result = await d.delegateToOpenCode(
        { prompt: 'Hola', directory: '/tmp/opencode/delegation-probe' },
        { service: null }
    );
    assert.equal(result.ok, false);
    assert.match(result.error, /no está corriendo/);
});

test('wave 056: prompt vacío o directorio relativo no tocan la red', async () => {
    let called = false;
    const fetchImpl = async () => {
        called = true;
        return json({});
    };
    assert.equal(
        (await d.delegateToOpenCode({ prompt: '   ', directory: '/tmp' }, { service, fetchImpl })).ok,
        false
    );
    assert.equal(
        (await d.delegateToOpenCode({ prompt: 'Hola', directory: 'relativo' }, { service, fetchImpl })).ok,
        false
    );
    assert.equal(called, false);
});
