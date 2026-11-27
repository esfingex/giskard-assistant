/**
 * Wave 035 — disciplina de output en el system header del chat.
 * El header documenta capacidades pero no CONDUCTA: los modelos (chicos y
 * grandes) divagaban en análisis largos, imprimían archivos completos y
 * reiniciaban análisis ya hechos. Test de drift: las directivas deben
 * seguir presentes (y las tools listadas incluyen edit_file, wave 033).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');

// promptBuilder (y su api) requieren vscode al cargar — mock mínimo del repo.
const vscodeMock = {
    workspace: {
        workspaceFolders: [{ uri: { fsPath: '/tmp/giskard-tests/ws', name: 'ws', index: 0 } }],
        getConfiguration: () => ({ get: (_k, d) => d, update: async () => {} }),
        onDidChangeConfiguration: () => ({ dispose() {} })
    },
    window: {},
    EventEmitter: class {},
    Uri: { file: (p) => ({ fsPath: p }) }
};
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === 'vscode') return vscodeMock;
    return originalLoad.call(this, request, parent, isMain);
};

const pb = require(path.join(__dirname, '..', 'out', 'adapters', 'promptBuilder.js'));
Module._load = originalLoad;

test('el header incluye la disciplina de output (wave 035)', () => {
    const header = pb.SYSTEM_CAPABILITIES_HEADER;
    assert.match(header, /OUTPUT DISCIPLINE/, 'directiva de disciplina presente');
    assert.match(header, /do not re-analyze from scratch/, 'no reiniciar análisis');
    assert.match(header, /cap reports at ~400 lines/, 'tope de largo declarado');
    assert.match(header, /Do not invent file paths/, 'prohibido inventar métricas');
    assert.match(header, /minimal change/, 'implementación mínima al pedir cambios');
    assert.match(header, /fix THAT/, 'corregir el fallo real, no reiniciar');
});

test('wave 074: crear un archivo se pide con write_file, no pegando el código', () => {
    const header = pb.SYSTEM_CAPABILITIES_HEADER;
    assert.match(header, /TO CREATE OR OVERWRITE A FILE/);
    assert.match(header, /"tool":"write_file"/);
    assert.match(header, /do NOT paste the whole file in the chat/);
});

test('el header conserva el contrato de herramientas (incluye edit_file, wave 033)', () => {
    const header = pb.SYSTEM_CAPABILITIES_HEADER;
    for (const tool of ['read_file', 'list_dir', 'search', 'glob', 'edit_file', 'write_file']) {
        assert.ok(header.includes(`"${tool}"`), `la tool ${tool} sigue documentada`);
    }
    assert.match(header, /BYTE-FOR-BYTE/, 'semántica byte-exacto de edit_file documentada');
});

test('wave 040: .giskard/instructions.md se inyecta con las reglas del proyecto', () => {
    const fsSync = require('node:fs');
    const loopSrc = fsSync.readFileSync(
        path.join(__dirname, '..', 'src', 'adapters', 'agentLoopProject.ts'),
        'utf8'
    );
    assert.match(
        loopSrc,
        /\.giskard\/instructions\.md/,
        'la ventana de instrucciones entra por loadProjectRules'
    );
});
