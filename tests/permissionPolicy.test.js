/**
 * Wave 118 — política de permisos declarativa (.giskard/permissions.json):
 * parseo, decisión y cacheo. Sin fs real: parseo puro + carga con tmp dir.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const pp = require(path.join(__dirname, '..', 'out', 'core', 'permissionPolicy.js'));

test('parsePolicy: JSON válido → mapa de efectos', () => {
    const p = pp.parsePolicy('{"exec":"deny","write_file":"ask","web_search":"allow"}');
    assert.deepEqual(p, { exec: 'deny', write_file: 'ask', web_search: 'allow' });
});

test('parsePolicy: inválido o con valores raros → se salta lo inválido', () => {
    assert.equal(pp.parsePolicy('no es json'), null);
    assert.equal(pp.parsePolicy('[1,2]'), null);
    assert.deepEqual(pp.parsePolicy('{"exec":"NUKE","write":"ask"}'), { write: 'ask' });
});

test('policyDecision: match exacto y case-insensitive; sin política → null', () => {
    const p = { exec: 'deny' };
    assert.equal(pp.policyDecision(p, 'exec'), 'deny');
    assert.equal(pp.policyDecision(p, 'EXEC'), 'deny');
    assert.equal(pp.policyDecision(p, 'read_file'), null);
    assert.equal(pp.policyDecision(null, 'exec'), null);
});

test('loadPolicy: lee .giskard/permissions.json del workspace', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'giskard-policy-'));
    fs.mkdirSync(path.join(root, '.giskard'), { recursive: true });
    fs.writeFileSync(path.join(root, '.giskard', 'permissions.json'), '{"exec":"deny"}');
    pp.invalidatePolicyCache();
    const p = pp.loadPolicy(root);
    assert.deepEqual(p, { exec: 'deny' });
    // sin archivo → null
    const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'giskard-policy2-'));
    pp.invalidatePolicyCache();
    assert.equal(pp.loadPolicy(root2), null);
});

test('denialMessage: actionable y no reintentar', () => {
    const m = pp.denialMessage('exec');
    assert.ok(m.includes('denegado'));
    assert.ok(m.includes('.giskard/permissions.json'));
    assert.ok(m.includes('No reintentes'));
});
