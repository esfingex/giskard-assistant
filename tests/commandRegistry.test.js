/**
 * Wave 109a — drift guard de comandos.
 *
 * La wave 103a borró `src/adapters/agentCommands.ts` y su `registerCommand`,
 * pero dejó `giskard-assistant.createCheckpoint` declarado en `package.json`:
 * la Command Palette lo mostraba y al ejecutarlo VS Code respondía
 * "command '...' not found". En el otro sentido, `revertLastAiChange` estaba
 * registrado pero no declarado, así que era invisible en la paleta.
 *
 * Regla: todo comando declarado se registra y todo comando registrado se
 * declara. Sin excepciones silenciosas.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const pkg = require(path.join(root, 'package.json'));

function walk(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return walk(full);
        return entry.name.endsWith('.ts') ? [full] : [];
    });
}

const sources = walk(path.join(root, 'src'))
    .map((file) => fs.readFileSync(file, 'utf8'))
    .join('\n');

const declared = pkg.contributes.commands.map((entry) => entry.command);
const registered = [...sources.matchAll(/registerCommand\(\s*['"]([^'"]+)['"]/g)].map(
    (match) => match[1]
);

test('wave 109a: todo comando declarado está registrado', () => {
    const missing = declared.filter((command) => !registered.includes(command));
    assert.deepEqual(missing, [], `declarados sin registerCommand: ${missing.join(', ')}`);
});

test('wave 109a: todo comando registrado está declarado en la paleta', () => {
    const orphan = registered.filter((command) => !declared.includes(command));
    assert.deepEqual(orphan, [], `registrados sin declarar: ${orphan.join(', ')}`);
});

test('wave 109a: no hay comandos declarados duplicados', () => {
    const duplicates = declared.filter((command, index) => declared.indexOf(command) !== index);
    assert.deepEqual(duplicates, [], `declaraciones duplicadas: ${duplicates.join(', ')}`);
});

test('wave 109a: menus y keybindings sólo referencian comandos declarados', () => {
    const refs = [];
    for (const items of Object.values(pkg.contributes.menus || {})) {
        for (const item of items) {
            if (typeof item.command === 'string') refs.push(item.command);
        }
    }
    for (const binding of pkg.contributes.keybindings || []) {
        if (typeof binding.command === 'string') refs.push(binding.command);
    }
    const unknown = [...new Set(refs)].filter((command) => !declared.includes(command));
    assert.deepEqual(unknown, [], `referencias sin declarar: ${unknown.join(', ')}`);
});
