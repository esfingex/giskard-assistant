/**
 * Wave 044 — políticas puras de seguridad: archivos sensibles y contención
 * de rutas. Se ejecutan sobre el output compilado (`npm run verify` compila).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');

const { isSensitivePath, isPathInside } = require('../out/core/security.js');

test('secretos: .env, claves y credenciales quedan bloqueados', () => {
    const blocked = [
        '.env',
        '.env.local',
        '.env.production',
        'config/.env',
        '.npmrc',
        '.netrc',
        '.ssh/id_rsa',
        'certs/server.pem',
        'certs/server.key',
        'certs/server.p12',
        'firebase-adminsdk-abc.json',
        'service-account-prod.json',
        'terraform.tfstate',
        'deploy/app.gpg'
    ];
    for (const file of blocked) {
        assert.equal(isSensitivePath(file), true, `${file} debe ser sensible`);
    }
});

test('plantillas de entorno y archivos normales siguen permitidos', () => {
    const allowed = [
        '.env.example',
        '.env.sample',
        '.env.template',
        'src/app.ts',
        'README.md',
        'config/settings.json',
        'docs/security.pem.md'
    ];
    for (const file of allowed) {
        assert.equal(isSensitivePath(file), false, `${file} NO debe ser sensible`);
    }
});

test('isPathInside: /repo no contiene /repo-evil', () => {
    const root = path.join(os.tmpdir(), 'giskard-security-root');
    assert.equal(isPathInside(root, path.join(root, 'src', 'a.ts')), true);
    assert.equal(isPathInside(root, root), true);
    assert.equal(isPathInside(root, path.join(root, '..', 'otro', 'a.ts')), false);
    assert.equal(isPathInside(root, path.join(`${root}-evil`, 'a.ts')), false);
});
