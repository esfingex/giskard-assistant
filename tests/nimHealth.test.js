/**
 * Wave 126 — salud NIM: "listed ≠ alive". Los probes reales del backend
 * deciden quién entra al picker. Puros, sin red.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const nh = require(path.join(__dirname, '..', 'out', 'core', 'providers', 'nimHealth.js'));

const HEALTH = [
    { id: 'z-ai/glm-5.3-flash', status: 'error' },
    { id: 'nvidia/nemotron-3.5-bolt-e4b', status: 'ok' },
    { id: 'mistralai/mistral-large-4-1t-a52b', status: 'ok' },
    { id: 'sin-status' } // sin campo status → ignorable
];

test('deadFromHealth: solo ids con status error', () => {
    const dead = nh.deadFromHealth(HEALTH);
    assert.equal(dead.size, 1);
    assert.ok(dead.has('z-ai/glm-5.3-flash'));
});

test('filterAliveByHealth: muertos fuera, vivos en orden', () => {
    const models = [
        'z-ai/glm-5.3-flash',
        'nvidia/nemotron-3.5-bolt-e4b',
        'mistralai/mistral-large-4-1t-a52b'
    ];
    const out = nh.filterAliveByHealth(models, HEALTH);
    assert.deepEqual(out, ['nvidia/nemotron-3.5-bolt-e4b', 'mistralai/mistral-large-4-1t-a52b']);
});

test('fail-soft: sin salud (backend caído) → lista completa sin filtrar', () => {
    const models = ['a', 'b'];
    assert.deepEqual(nh.filterAliveByHealth(models, []), ['a', 'b']);
});

test('fetchNimHealth con fetch fake: parsea data.models', async () => {
    const fake = async () => ({
        ok: true,
        json: async () => ({ data: { models: HEALTH } })
    });
    const out = await nh.fetchNimHealth('http://localhost:3500', 'probe', fake);
    assert.equal(out.length, 4);
    // backend caído → null (no filtrar)
    const broken = async () => {
        throw new Error('ECONNREFUSED');
    };
    assert.equal(await nh.fetchNimHealth('http://localhost:3500', 'probe', broken), null);
});
