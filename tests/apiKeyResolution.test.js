/**
 * Wave 044 — resolución de API keys fail-closed: el tag pedido no debe
 * terminar usando la key/URL de otra conexión (cross-provider leak).
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { resolveApiKeyForTag } = require('../out/core/connectionStoreApiKeys.js');

const connections = [
    { id: 1, tag: 'nvidia', url: 'https://nvidia.example', secretRef: 'nvidia-ref' },
    { id: 2, tag: 'openrouter', url: 'https://openrouter.example', secretRef: 'openrouter-ref' }
];
const keys = {
    'nvidia-ref': 'nvapi-key',
    'openrouter-ref': 'sk-or-key'
};
const secrets = { get: async (ref) => keys[ref] || null };

test('tag exacto: devuelve la key y URL de esa conexión', async () => {
    const cache = new Map();
    const result = await resolveApiKeyForTag(
        connections,
        connections[1],
        secrets,
        cache,
        'nvidia'
    );
    assert.equal(result.apiKey, 'nvapi-key');
    assert.equal(result.url, 'https://nvidia.example');
});

test('tag sin key: falla cerrado aunque la conexión activa tenga una key', async () => {
    const cache = new Map();
    const result = await resolveApiKeyForTag(
        connections,
        connections[1],
        secrets,
        cache,
        'deepseek'
    );
    assert.equal(result, null, 'no debe usar la key de openrouter/nvidia');
});

test('sin tag: usa la conexión activa como única fuente razonable', async () => {
    const cache = new Map();
    const result = await resolveApiKeyForTag(connections, connections[1], secrets, cache);
    assert.equal(result.apiKey, 'sk-or-key');
    assert.equal(result.url, 'https://openrouter.example');
});

test('caché por tag: no contamina una consulta con otro proveedor', async () => {
    const cache = new Map();
    const nvidia = await resolveApiKeyForTag(connections, connections[1], secrets, cache, 'nvidia');
    const openrouter = await resolveApiKeyForTag(connections, connections[1], secrets, cache, 'openrouter');
    assert.equal(nvidia.apiKey, 'nvapi-key');
    assert.equal(openrouter.apiKey, 'sk-or-key');
});
