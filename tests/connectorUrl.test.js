/**
 * Wave 058 — la URL del conector giskard-sys nunca cae a un proveedor remoto.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { selectConnectorUrl } = require(path.join(__dirname, '..', 'out', 'core', 'connectorUrl.js'));

test('wave 058: prioriza giskard activo y limpia trailing slash', () => {
    const url = selectConnectorUrl(
        [
            { url: 'https://opencode.ai/inference/go/openai/v1', tag: 'opencode-go', isActive: true },
            { url: 'http://127.0.0.1:3500/', tag: 'giskard-sys', isActive: true }
        ],
        'http://localhost:3500'
    );
    assert.equal(url, 'http://127.0.0.1:3500');
});

test('wave 058: usa un giskard no activo antes que el fallback', () => {
    assert.equal(
        selectConnectorUrl(
            [
                { url: 'https://api.nvidia.com/v1', tag: 'nvidia', isActive: true },
                { url: 'http://localhost:3500', tag: 'giskard-sys', isActive: false }
            ],
            'http://localhost:9999'
        ),
        'http://localhost:3500'
    );
});

test('wave 058: sin giskard NO usa el proveedor remoto activo', () => {
    assert.equal(
        selectConnectorUrl(
            [{ url: 'https://opencode.ai/inference/go/openai/v1', tag: 'opencode-go', isActive: true }],
            'http://localhost:3500'
        ),
        'http://localhost:3500'
    );
});

test('wave 058: configurado vacío cae al default local', () => {
    assert.equal(selectConnectorUrl([], ''), 'http://localhost:3500');
    assert.equal(selectConnectorUrl(null, '  '), 'http://localhost:3500');
});
