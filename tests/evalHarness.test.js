/**
 * Wave 050 — contrato del arnés de evaluación.
 *
 * El arnés solo vale si mide el producto: estos tests congelan (a) que el
 * system prompt del eval no derive del protocolo real de la extensión,
 * (b) que la extracción de payloads de edición siga la semántica del webview,
 * y (c) que las tareas estén bien formadas (id único, familia válida, checks).
 *
 * Los módulos del arnés son ESM: se cargan con `import()` para no exigir
 * `require(esm)` (Node 20 en CI).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const loadPrompt = () => import('../evals/lib/prompt.mjs');
const loadChecks = () => import('../evals/lib/checks.mjs');

const productPrompt = fs.readFileSync(
    path.join(ROOT, 'src', 'adapters', 'promptBuilder.ts'),
    'utf8'
);

test('drift guard: el protocolo del eval existe en el prompt real del producto', async () => {
    const { EVAL_SYSTEM_PROMPT } = await loadPrompt();
    const sentinels = [
        'Emit tool calls as <tool_call>',
        'Always wrap the JSON in one of those tags; never leave a bare JSON object',
        'old_text must match BYTE-FOR-BYTE',
        'provide a larger unique block or add "replace_all": true',
        'use workspace-relative paths',
        'do not invent file paths, sizes, line counts or metrics you did not verify with tools'
    ];
    for (const sentinel of sentinels) {
        assert.ok(
            productPrompt.toLowerCase().includes(sentinel.toLowerCase()),
            `el prompt del producto ya no contiene: "${sentinel}"`
        );
        assert.ok(
            EVAL_SYSTEM_PROMPT.toLowerCase().includes(sentinel.toLowerCase()),
            `el prompt del eval no contiene: "${sentinel}"`
        );
    }
});

test('extractEdits: tag [TOOL_CALL] preserva old_text/new_text', async () => {
    const { extractEdits } = await loadChecks();
    const text =
        'antes [TOOL_CALL] {"tool":"edit_file","args":{"path":"index.js","old_text":"a","new_text":"b"}} [/END_TOOL] despues';
    const edits = extractEdits(text);
    assert.equal(edits.length, 1);
    assert.equal(edits[0].action, 'edit_file');
    assert.equal(edits[0].oldText, 'a');
    assert.equal(edits[0].newText, 'b');
});

test('extractEdits: JSON suelto y alias de acción', async () => {
    const { extractEdits } = await loadChecks();
    const edits = extractEdits('{"action":"edit","path":"x.js","old_text":"1","new_text":"2"}');
    assert.equal(edits.length, 1);
    assert.equal(edits[0].action, 'edit');
    assert.equal(edits[0].oldText, '1');
});

test('extractEdits: no confunde lecturas con ediciones', async () => {
    const { extractEdits } = await loadChecks();
    assert.equal(extractEdits('[TOOL_CALL] {"tool":"read_file","args":{"path":"a"}} [/END_TOOL]').length, 0);
});

test('stripFences: quita fences json', async () => {
    const { stripFences } = await loadChecks();
    assert.equal(stripFences('```json\n{"a":1}\n```'), '{"a":1}');
    assert.equal(stripFences('{"a":1}'), '{"a":1}');
});

test('tasks: ids únicos, familias válidas y checks no vacíos', () => {
    const dir = path.join(ROOT, 'evals', 'tasks');
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
    assert.ok(files.length >= 10, 'el arnés necesita al menos 10 tareas');
    const ids = new Set();
    const families = new Set(['comprehension', 'exact-edit', 'json', 'agentic']);
    for (const file of files) {
        const task = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
        assert.ok(task.id, `${file}: sin id`);
        assert.ok(!ids.has(task.id), `${file}: id duplicado ${task.id}`);
        ids.add(task.id);
        assert.ok(families.has(task.family), `${file}: familia inválida ${task.family}`);
        assert.ok(Array.isArray(task.checks) && task.checks.length > 0, `${file}: sin checks`);
        assert.ok(Array.isArray(task.stub) && task.stub.length > 0, `${file}: sin stub para eval:stub`);
        if (task.fixture) {
            const fixtureDir = path.join(ROOT, 'evals', 'fixtures', task.fixture);
            assert.ok(fs.existsSync(fixtureDir), `${file}: fixture inexistente ${task.fixture}`);
            for (const rel of task.context || []) {
                assert.ok(
                    fs.existsSync(path.join(fixtureDir, rel)),
                    `${file}: context inexistente ${task.fixture}/${rel}`
                );
            }
        }
        if (task.family === 'exact-edit') {
            assert.ok(
                task.checks.some((c) => c.kind === 'edit' && c.file && c.run),
                `${file}: una tarea de edición debe verificar el archivo resultante y correr su check`
            );
        }
        if (task.family === 'agentic') {
            assert.ok(
                task.checks.some((c) => c.kind === 'tools'),
                `${file}: una tarea agéntica debe exigir uso de tools`
            );
        }
    }
    // El arnés debe contener al menos un check negativo (anti-alucinación).
    const hasNegative = files.some((f) => {
        const task = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        return (task.checks || []).some((c) => Array.isArray(c.absent) && c.absent.length > 0);
    });
    assert.ok(hasNegative, 'el arnés necesita al menos un check negativo (absent)');
});
