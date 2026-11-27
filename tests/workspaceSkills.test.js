/**
 * Wave 109 — skills del workspace: escaneo, frontmatter, índice y caché.
 *
 * Fixtures reales en tmp con la estructura que instala gaoyuan.skills-vscode:
 * .agents/skills/<carpeta>/SKILL.md (más una skill en .claude/skills para
 * probar la segunda carpeta estándar).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

// stub de vscode (convención de toolExecCwd): workspace raíz temporal
const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'giskard-skills-ws-'));
const vscodeStub = {
    workspace: {
        isTrusted: true,
        workspaceFolders: [{ uri: { fsPath: workspaceRoot }, name: 'demo' }],
        getConfiguration: () => ({ get: (_key, fallback) => fallback })
    },
    window: { showInformationMessage: () => {} }
};
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === 'vscode') return vscodeStub;
    return originalLoad.call(this, request, parent, isMain);
};
const ws = require(path.join(__dirname, '..', 'out', 'core', 'workspaceSkills.js'));
const cw = require(path.join(__dirname, '..', 'out', 'core', 'contextWindow.js'));
Module._load = originalLoad;

function mkSkill(root, folder, sub, frontmatter, body) {
    const dir = path.join(root, folder, sub);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), frontmatter + '\n' + (body || ''));
}

function setupWorkspace() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'giskard-skills-'));
    mkSkill(
        root,
        '.agents/skills',
        'b-design',
        '---\nname: ui-design\ndescription: "Diseña UI y componentes visuales. Actívala para maquetas."\n---\n\n# Cuerpo'
    );
    mkSkill(
        root,
        '.agents/skills',
        'a-research',
        '---\nname: autoresearch\ndescription:Investiga temas en profundidad.\n---\nCuerpo B'
    );
    // Wave 119: skill ANIDADA a profundidad 2 (caso real de gaoyuan.skills-vscode)
    mkSkill(
        root,
        '.agents/skills',
        'pack-grande/.claude/skills/banner',
        '---\nname: banner-design\ndescription: Diseña banners para campañas.\n---\n'
    );
    mkSkill(root, '.agents/skills', 'broken-sin-frontmatter', '# solo markdown, sin frontmatter');
    mkSkill(root, '.agents/skills', 'broken-sin-name', '---\ndescription: sin nombre\n---\n');
    mkSkill(
        root,
        '.claude/skills',
        'gamma',
        '---\nname: gamma-docs\ndescription: "Docs multi-línea\n  continuación que NO debe aparecer"\n---\n'
    );
    return root;
}

test('collectWorkspaceSkills: escanea carpetas, salta rotos, ordena y dedup', async () => {
    const root = setupWorkspace();
    const entries = await ws.collectWorkspaceSkills(root);
    assert.equal(entries.length, 4); // 2 + anidada de .agents + 1 de .claude; los 2 rotos fuera
    // orden alfabético por name
    assert.deepEqual(
        entries.map((e) => e.name),
        ['autoresearch', 'banner-design', 'gamma-docs', 'ui-design']
    );
    // rutas relativas al workspace
    const design = entries.find((e) => e.name === 'ui-design');
    assert.equal(design.path, path.join('.agents/skills', 'b-design', 'SKILL.md'));
    // descripción con comillas → limpiadas; multi-línea → sólo la primera
    assert.equal(design.description, 'Diseña UI y componentes visuales. Actívala para maquetas.');
    assert.equal(entries.find((e) => e.name === 'gamma-docs').description, 'Docs multi-línea');
    assert.ok(!entries.find((e) => e.name === 'gamma-docs').description.includes('continuación'));
});

test('collectWorkspaceSkills: cache por TTL (2ª llamada no re-escanea)', async () => {
    const root = setupWorkspace();
    const first = await ws.collectWorkspaceSkills(root);
    // mutar el disco DESPUÉS: la caché no debe verlo hasta invalidar
    mkSkill(root, '.agents/skills', 'nueva', '---\nname: nueva-skill\ndescription: x\n---\n');
    const cached = await ws.collectWorkspaceSkills(root);
    assert.equal(cached.length, first.length);
    ws.invalidateSkillsCache();
    const fresh = await ws.collectWorkspaceSkills(root);
    assert.equal(fresh.length, first.length + 1);
});

test('buildSkillsIndexPrompt: índice con encabezado y rutas', () => {
    const entries = [
        { name: 'autoresearch', description: 'Investiga temas.', path: '.agents/skills/a/SKILL.md' },
        { name: 'ui-design', description: '', path: '.agents/skills/b/SKILL.md' }
    ];
    const out = ws.buildSkillsIndexPrompt(entries);
    assert.ok(out.includes('## Skills del workspace'));
    assert.ok(out.includes('- autoresearch: Investiga temas. (.agents/skills/a/SKILL.md)'));
    assert.ok(out.includes('- ui-design: (sin descripción)'));
    assert.ok(!out.includes('truncado'));
});

test('buildSkillsIndexPrompt: vacío → cadena vacía', () => {
    assert.equal(ws.buildSkillsIndexPrompt([]), '');
});

test('buildSkillsIndexPrompt: respeta el presupuesto y avisa el truncado', () => {
    const many = Array.from({ length: 80 }, (_, i) => ({
        name: 'skill-' + i,
        description: 'x'.repeat(60),
        path: '.agents/skills/s' + i + '/SKILL.md'
    }));
    const out = ws.buildSkillsIndexPrompt(many);
    assert.ok(out.includes('índice truncado'));
    assert.ok(cw.estimateTokens(out) <= ws.INDEX_TOKEN_BUDGET + 60); // margen del aviso
    assert.ok(!out.includes('skill-79')); // las últimas quedaron fuera
});

test('parseFrontmatter: sin frontmatter o sin name → null', () => {
    assert.equal(ws.parseFrontmatter('# markdown plano'), null);
    assert.equal(ws.parseFrontmatter('---\ndescription: x\n---\n'), null);
    assert.equal(ws.parseFrontmatter('---\nsin cierre\n'), null);
});
