/**
 * Wave 108 — jaula de `exec` con bubblewrap.
 *
 * Regresión vista en vivo: el modelo hizo `ls ../giskard-sys` y leyó archivos
 * de un proyecto hermano. El sandbox de archivos no aplicaba a comandos.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const sb = require(path.join(__dirname, '..', 'out', 'core', 'execSandbox.js'));

const always = () => true;

test('wave 108: sin bwrap el plan falla (fail-closed)', () => {
    const plan = sb.buildSandboxExec({
        bin: 'ls',
        args: ['..'],
        workspace: '/tmp/opencode/ws',
        bwrapPath: null,
        exists: always
    });
    assert.match(String(plan.error), /bubblewrap/);
});

test('wave 108: el plan monta el workspace rw y oculta el resto', () => {
    const plan = sb.buildSandboxExec({
        bin: 'python3',
        args: ['-m', 'venv', '.venv'],
        workspace: '/home/u/proj',
        bwrapPath: '/usr/bin/bwrap',
        exists: always
    });
    assert.equal(plan.command, '/usr/bin/bwrap');
    const args = plan.args;
    assert.ok(args.includes('--ro-bind'), 'sistema en sólo lectura');
    assert.ok(args.includes('--bind'), 'workspace montado');
    const bindAt = args.indexOf('--bind');
    assert.equal(args[bindAt + 1], '/home/u/proj');
    assert.equal(args[bindAt + 2], '/home/u/proj');
    assert.ok(args.includes('--chdir'));
    assert.ok(args.includes('--tmpfs'), '/tmp privado');
    assert.ok(args.includes('--die-with-parent'));
    // HOME vacío dentro de la jaula (caches de npm/pip no tocan el real).
    const envAt = args.indexOf('--setenv');
    assert.deepEqual(args.slice(envAt, envAt + 3), ['--setenv', 'HOME', '/home/sandbox']);
    // El comando original va al final, después de `--`.
    const sep = args.indexOf('--');
    assert.deepEqual(args.slice(sep + 1), ['python3', '-m', 'venv', '.venv']);
});

test('wave 108: no monta directorios de sistema inexistentes', () => {
    const plan = sb.buildSandboxExec({
        bin: 'true',
        args: [],
        workspace: '/tmp/opencode/ws',
        bwrapPath: '/usr/bin/bwrap',
        exists: (p) => p !== '/lib64'
    });
    const args = plan.args;
    assert.ok(!args.includes('/lib64'));
    assert.ok(args.includes('/usr'));
});

test('wave 108 (integración): un comando no puede leer el hermano del workspace', (t) => {
    const bwrap = sb.findBwrap();
    if (!bwrap) {
        t.skip('bwrap no instalado');
        return;
    }
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'giskard-sbx-'));
    const ws = path.join(base, 'ws');
    fs.mkdirSync(ws, { recursive: true });
    fs.mkdirSync(path.join(base, 'secret'), { recursive: true });
    fs.writeFileSync(path.join(base, 'secret', 's.txt'), 'TOP SECRET');

    const run = (script) => {
        const plan = sb.buildSandboxExec({
            bin: '/bin/sh',
            args: ['-c', script],
            workspace: ws,
            bwrapPath: bwrap
        });
        return spawnSync(plan.command, plan.args, { encoding: 'utf8', timeout: 20000 });
    };

    const listing = run('pwd; ls ..');
    const read = run('cat ../secret/s.txt');
    fs.rmSync(base, { recursive: true, force: true });

    assert.equal(listing.status, 0, listing.stderr);
    const lines = listing.stdout.trim().split('\n');
    assert.equal(lines[0], ws);
    assert.deepEqual(lines.slice(1), ['ws'], 'el directorio padre sólo muestra el workspace');
    assert.notEqual(read.status, 0, 'leer el hermano debe fallar');
    assert.doesNotMatch(read.stdout + read.stderr, /TOP SECRET/);
});
