/**
 * Wave 044 — políticas puras de seguridad: archivos sensibles y contención
 * de rutas. Se ejecutan sobre el output compilado (`npm run verify` compila).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const { isSensitivePath, isPathInside, isBlockedWorkspacePath, isAllowedProjectRulePath } =
    require('../out/core/security.js');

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

test('artefactos: bloqueo por segmento, no por substring (wave 052)', () => {
    // Falsos positivos que provocaba `includes('out/')`: estas rutas son
    // código legítimo y deben seguir siendo legibles.
    const allowed = [
        'src/layout/index.ts',
        'src/about/page.tsx',
        'src/components/layout/grid.ts',
        'src/output/format.ts',
        'src/targets/release.ts',
        'redist/app.js',
        'docs/routing.md'
    ];
    for (const file of allowed) {
        assert.equal(isBlockedWorkspacePath(file), false, `${file} NO debe bloquearse`);
    }

    const blocked = [
        'out/app.js',
        'OUT/app.js',
        'node_modules/pkg/index.js',
        'packages/a/node_modules/b/index.js',
        'dist/app.js',
        'target/debug/app',
        '.git/config',
        'src\\out\\app.js'
    ];
    for (const file of blocked) {
        assert.equal(isBlockedWorkspacePath(file), true, `${file} debe bloquearse`);
    }
});

test('reglas de proyecto: solo realpath dentro del workspace y no sensible (wave 052)', () => {
    const root = path.join(os.tmpdir(), 'giskard-rules-root');
    assert.equal(isAllowedProjectRulePath(root, path.join(root, 'AGENTS.md')), true);
    assert.equal(
        isAllowedProjectRulePath(root, path.join(root, '.giskard', 'instructions.md')),
        true
    );
    // Symlink a un secreto (el adapter resuelve el realpath antes de decidir).
    assert.equal(isAllowedProjectRulePath(root, path.join(root, '.env')), false);
    assert.equal(isAllowedProjectRulePath(root, path.join(root, '.ssh', 'id_rsa')), false);
    // Symlink que sale del workspace, incluso con el prefijo parecido.
    assert.equal(
        isAllowedProjectRulePath(root, path.join(root, '..', 'evil', 'AGENTS.md')),
        false
    );
    assert.equal(isAllowedProjectRulePath(root, path.join(`${root}-evil`, 'AGENTS.md')), false);
});

test('reglas de proyecto: symlink real a un secreto externo se rechaza (wave 052)', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'giskard-rule-symlink-'));
    const root = path.join(base, 'repo');
    fs.mkdirSync(root);
    const outside = path.join(base, 'secret.txt');
    fs.writeFileSync(outside, 'SECRET');
    const link = path.join(root, 'AGENTS.md');
    fs.symlinkSync(outside, link);

    const rootReal = fs.realpathSync(root);
    const linkReal = fs.realpathSync(link);
    assert.equal(isAllowedProjectRulePath(rootReal, linkReal), false);

    // Un archivo legítimo dentro del workspace sigue permitido.
    const legit = path.join(root, 'README.md');
    fs.writeFileSync(legit, '# repo');
    assert.equal(isAllowedProjectRulePath(rootReal, fs.realpathSync(legit)), true);
});
