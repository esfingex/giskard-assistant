/**
 * Wave 108 — proveedores locales sin API key.
 * Regresión: el chat exigía key para toda conexión "remote", incluido un
 * proveedor en 127.0.0.1 (LM Studio/vLLM/harness).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { isLoopbackUrl } = require(path.join(__dirname, '..', 'out', 'core', 'localUrl.js'));

test('wave 108: loopback se reconoce (IPv4, localhost, IPv6)', () => {
    assert.equal(isLoopbackUrl('http://127.0.0.1:4010/v1'), true);
    assert.equal(isLoopbackUrl('http://localhost:1234/v1'), true);
    assert.equal(isLoopbackUrl('http://[::1]:8080/v1'), true);
    assert.equal(isLoopbackUrl('http://127.0.0.1'), true);
});

test('wave 108: proveedores remotos NO son loopback', () => {
    assert.equal(isLoopbackUrl('https://opencode.ai/inference/go/openai/v1'), false);
    assert.equal(isLoopbackUrl('https://integrate.api.nvidia.com/v1'), false);
    assert.equal(isLoopbackUrl('http://192.168.1.10:1234/v1'), false);
    assert.equal(isLoopbackUrl(''), false);
    assert.equal(isLoopbackUrl(undefined), false);
    assert.equal(isLoopbackUrl('no es url'), false);
});
