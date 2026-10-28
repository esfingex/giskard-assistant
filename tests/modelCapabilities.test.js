// Wave 014 — filtro 🎁 Free Tier: la heurística de capacidades reconoce `:free`.
// Patrón agentRegistry.test.js: importa el módulo compilado out/core/*.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { getModelCapabilities } = require('../out/core/modelCapabilities.js');

test('free tier: ids con sufijo :free se marcan como free', () => {
    const caps = getModelCapabilities('meta-llama/llama-3.3-70b-instruct:free');
    assert.equal(caps.free, true);
    assert.equal(caps.tools, true, 'el mismo id conserva sus caps normales');
});

test('free tier: ids sin :free NO se marcan como free', () => {
    assert.equal(getModelCapabilities('deepseek/deepseek-chat').free, false);
    assert.equal(getModelCapabilities('qwen2.5-coder:7b').free, false);
    // Ollama local: gratis en la práctica pero NO es free tier del proveedor
    assert.equal(getModelCapabilities('qwen/qwen2.5-72b-instruct').free, false);
});

test('free: falso positivo programado fuera ("freedom" no es :free)', () => {
    assert.equal(getModelCapabilities('freedom-model-7b').free, false);
});
