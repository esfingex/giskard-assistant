/**
 * Wave 100 — detección del chequeo del proyecto (core/projectCheck.ts).
 * Regla de seguridad: la tool `check` sólo corre comandos FIJOS detectados;
 * el modelo no puede inyectar comandos por `path`.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { detectCheckPlan } = require(path.join(__dirname, '..', 'out', 'core', 'projectCheck.js'));

test('wave 100: .mjs → node --check con el archivo', () => {
    const plan = detectCheckPlan({ rootFiles: [], targetPath: 'stats.mjs' });
    assert.equal(plan.command, 'node');
    assert.deepEqual(plan.args, ['--check', 'stats.mjs']);
});

test('wave 100: .rs con Cargo.toml → cargo check; sin él → rustc metadata', () => {
    const withCargo = detectCheckPlan({ rootFiles: ['Cargo.toml'], targetPath: 'src/main.rs' });
    assert.equal(withCargo.command, 'cargo');
    assert.deepEqual(withCargo.args, ['check', '--quiet']);

    const bare = detectCheckPlan({ rootFiles: [], targetPath: 'main.rs' });
    assert.equal(bare.command, 'rustc');
    assert.ok(bare.args.includes('--emit=metadata'));
    assert.ok(bare.args.includes('main.rs'));
});

test('wave 100: .go usa go vet (proyecto o archivo)', () => {
    const proj = detectCheckPlan({ rootFiles: ['go.mod'], targetPath: 'main.go' });
    assert.deepEqual(proj.args, ['vet', './...']);
    const single = detectCheckPlan({ rootFiles: [], targetPath: 'main.go' });
    assert.deepEqual(single.args, ['vet', 'main.go']);
});

test('wave 100: .py valida sintaxis con ast (sin escribir __pycache__)', () => {
    const plan = detectCheckPlan({ rootFiles: [], targetPath: 'app.py' });
    assert.equal(plan.command, 'python3');
    assert.ok(plan.args.some((a) => a.includes('ast.parse')));
    assert.ok(!plan.args.some((a) => a.includes('py_compile')), 'no debe compilar a bytecode');
});

test('wave 100: .ts con tsconfig chequea el proyecto entero', () => {
    const plan = detectCheckPlan({ rootFiles: ['tsconfig.json'], targetPath: 'src/a.ts' });
    assert.deepEqual(plan.args, ['tsc', '--noEmit']);
});

test('wave 100: sin archivo, los marcadores de proyecto mandan', () => {
    assert.equal(detectCheckPlan({ rootFiles: ['go.mod'] }).label, 'go vet ./...');
    assert.equal(detectCheckPlan({ rootFiles: ['Cargo.toml'] }).command, 'cargo');
    assert.equal(detectCheckPlan({ rootFiles: ['tsconfig.json'] }).command, 'npx');
    assert.equal(
        detectCheckPlan({ rootFiles: ['package.json'], lintScript: 'eslint .' }).label,
        'npm run lint'
    );
    assert.equal(detectCheckPlan({ rootFiles: ['pyproject.toml'] }).label, 'compileall');
});

test('wave 100: scripts.lint manda sobre el chequeo puntual del archivo', () => {
    const plan = detectCheckPlan({
        rootFiles: ['package.json'],
        targetPath: 'stats.mjs',
        lintScript: 'node --test'
    });
    assert.equal(plan.label, 'npm run lint');
    assert.deepEqual(plan.args, ['run', 'lint']);
});

test('wave 100: sin chequeo conocido devuelve null (el modelo debe usar exec)', () => {
    assert.equal(detectCheckPlan({ rootFiles: [], targetPath: 'notas.txt' }), null);
    assert.equal(detectCheckPlan({ rootFiles: ['package.json'] }), null);
    assert.equal(detectCheckPlan({ rootFiles: [] }), null);
});
