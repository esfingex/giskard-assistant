/**
 * Wave 045 — auditoría del trabajo de seguridad del agente:
 * core/security.ts (puro) — rutas sensibles + contención por path.relative.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const sec = require(path.join(__dirname, '..', 'out', 'core', 'security.js'));

test('rutas sensibles: credenciales y claves rechazadas', () => {
    for (const p of ['.env', '.env.local', 'id_rsa', 'secrets.yml', 'keys.pem', 'service-account-gke.json']) {
        assert.equal(sec.isSensitivePath(p), true, `${p} debe ser sensible`);
    }
    assert.equal(sec.isSensitivePath('config/service-account-prod.json'), true, 'patrón cloud');
    assert.equal(sec.isSensitivePath('.ssh/id_ed25519'), true, 'segmento sensible');
    assert.equal(sec.isSensitivePath('/home/u/.aws/credentials'), true, 'AWS dir');
});

test('falso-positivos protegidos: plantillas y código normal siguen legibles', () => {
    assert.equal(sec.isSensitivePath('.env.example'), false, 'las plantillas de env no llevan valores');
    assert.equal(sec.isSensitivePath('.env.sample'), false);
    assert.equal(sec.isSensitivePath('src/main.ts'), false);
    assert.equal(sec.isSensitivePath('package.json'), false);
    assert.equal(sec.isSensitivePath('test-keys.test.ts'), false, 'matches parciales no cuentan');
});

test('contención: path.relative neutraliza los falsos positivos de startsWith', () => {
    const root = '/repo';
    assert.equal(sec.isPathInside(root, '/repo/a.ts'), true);
    assert.equal(sec.isPathInside(root, '/repo/sub/x.ts'), true);
    assert.equal(sec.isPathInside(root, '/repo'), true, 'la raíz misma');
    assert.equal(sec.isPathInside(root, '/repo-evil/x.ts'), false, 'startsWith diría sí: substring trampa');
    assert.equal(sec.isPathInside(root, '/repo/../etc/passwd'), false, 'traversal resuelto');
    assert.equal(sec.isPathInside(root, '/etc/passwd'), false);
});

test('rutas relativas y con Windows-style separators normalizan', () => {
    assert.equal(sec.isSensitivePath('src\\.env'), true);
    assert.equal(sec.isSensitivePath('./id_rsa'), true);
});
