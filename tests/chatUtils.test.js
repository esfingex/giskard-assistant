// Tests unitarios de media/chatUtils.js (wave 011)
// node:test + vm: cargan el script del webview sin DOM, sin dependencias.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const sandbox = {
    acquireVsCodeApi: () => ({ postMessage: () => {} }),
    console
};
vm.createContext(sandbox);

// wave E: el código se dividió en chatUtils + chatTools + chatMarkdown
// (mismo scope global compartido; se cargan en orden como en htmlShell).
for (const file of [
    'chatUtils.js',
    'chatToolParser.js',
    'chatToolApproval.js',
    'chatWebTools.js',
    'chatTools.js',
    'chatMarkdown.js'
]) {
    const part = fs.readFileSync(path.join(__dirname, '..', 'media', file), 'utf8');
    vm.runInContext(part, sandbox);
}

const parseToolCalls = sandbox.parseToolCalls;
const preprocessMarkdown = sandbox.preprocessMarkdown;
const normalizeThinkingTags = sandbox.normalizeThinkingTags;
const splitThinkingBlocks = sandbox.splitThinkingBlocks;
const stripThinking = sandbox.stripThinking;
const escapeHtml = sandbox.escapeHtml;

// ─── parseToolCalls ───────────────────────────────────────────────────────────

test('parseToolCalls: ambos formatos se parsean', () => {
    const text =
        'Normal [TOOL_CALL] {"action":"read_file","path":"a.ts"} [/END_TOOL] ' +
        'y luego <tool_call>{"action":"list_dir","path":"src"}</tool_call>.';
    const { cleanText, toolCalls } = parseToolCalls(text);
    assert.equal(toolCalls.length, 2);
    assert.equal(toolCalls[0].action, 'read_file');
    assert.equal(toolCalls[1].action, 'list_dir');
    assert.ok(!cleanText.includes('[TOOL_CALL]'));
    assert.ok(!cleanText.includes('<tool_call>'));
});

test('parseToolCalls: delimitadores mezclados NO matchean', () => {
    // [TOOL_CALL] con cierre </tool_call> = formatos cruzados: se ignora
    const text = 'Inicio [TOOL_CALL] {"a":1} </tool_call> fin.';
    const { toolCalls } = parseToolCalls(text);
    assert.equal(toolCalls.length, 0);
});

test('parseToolCalls: check sin path es válido (wave 100)', () => {
    // El modelo puede pedir el chequeo del proyecto entero; antes el parser
    // exigía path/query/pattern/command y DESCARTABA la llamada (quedaba el
    // JSON crudo en el chat y el turno terminaba sin correr nada).
    const bare = parseToolCalls('Corro el chequeo.{"tool":"check","args":{}}');
    assert.equal(bare.toolCalls.length, 1);
    assert.equal(bare.toolCalls[0].action, 'check');
    assert.ok(!bare.cleanText.includes('"tool"'));

    const tagged = parseToolCalls('<tool_call>{"tool":"check"}</tool_call>');
    assert.equal(tagged.toolCalls.length, 1);
    assert.equal(tagged.toolCalls[0].action, 'check');

    // Las tools que SÍ necesitan target siguen descartándose.
    const bogus = parseToolCalls('{"tool":"read_file","args":{}}');
    assert.equal(bogus.toolCalls.length, 0);
});

test('parseToolCalls: formato OpenAI {"name","arguments"} (wave 100)', () => {
    // Nemotron/GPT-style: es el formato con el que muchos modelos "piensan"
    // las function calls. Antes se DESCARTABA y el turno terminaba en silencio.
    const tagged = parseToolCalls('<tool_call>{"name":"check","arguments":{}}</tool_call>');
    assert.equal(tagged.toolCalls.length, 1);
    assert.equal(tagged.toolCalls[0].action, 'check');

    const withArgs = parseToolCalls(
        'Voy a leerlo.<tool_call>{"name":"read_file","arguments":{"path":"stats.mjs"}}</tool_call>'
    );
    assert.equal(withArgs.toolCalls.length, 1);
    assert.equal(withArgs.toolCalls[0].action, 'read_file');
    assert.equal(withArgs.toolCalls[0].path, 'stats.mjs');
    assert.equal(withArgs.cleanText, 'Voy a leerlo.');

    // arguments como STRING JSON (algunos proveedores lo serializan así).
    const asString = parseToolCalls(
        '<tool_call>{"name":"edit_file","arguments":"{\\"path\\":\\"a.mjs\\",\\"old_text\\":\\"x\\",\\"new_text\\":\\"y\\"}"}</tool_call>'
    );
    assert.equal(asString.toolCalls.length, 1);
    assert.equal(asString.toolCalls[0].action, 'edit_file');
    assert.equal(asString.toolCalls[0].path, 'a.mjs');
    assert.equal(asString.toolCalls[0].oldText, 'x');
});

test('parseToolCalls: JSON invalido se descarta sin romper', () => {
    const text =
        '<tool_call>no es json</tool_call> y [TOOL_CALL] {"action":"glob","pattern":"**/*.ts"} [/END_TOOL]';
    const { toolCalls } = parseToolCalls(text);
    assert.equal(toolCalls.length, 1);
    assert.equal(toolCalls[0].action, 'glob');
});

test('parseToolCalls: texto vacio devuelve vacio', () => {
    const { cleanText, toolCalls } = parseToolCalls('');
    assert.equal(cleanText, '');
    assert.equal(toolCalls.length, 0);
});

test('wave 057: parseToolCalls conserva start_line/end_line (snake y camel)', () => {
    const a = parseToolCalls(
        '[TOOL_CALL] {"tool":"read_file","args":{"path":"src/a.ts","start_line":10,"end_line":20}} [/END_TOOL]'
    ).toolCalls[0];
    assert.equal(a.startLine, 10);
    assert.equal(a.endLine, 20);

    const b = parseToolCalls(
        '<tool_call>{"action":"read_file","path":"src/b.ts","startLine":3,"endLine":9}</tool_call>'
    ).toolCalls[0];
    assert.equal(b.startLine, 3);
    assert.equal(b.endLine, 9);
});

test('wave 068: tool_call SIN cierre se parsea si el JSON está completo', () => {
    const content = 'print({"x": 1})\nif __name__ == "__main__":\n    main()\n';
    const raw =
        '<tool_call>' + JSON.stringify({ tool: 'write_file', args: { path: 'pdf_to_text.py', content } });
    const { cleanText, toolCalls } = parseToolCalls(raw);
    assert.equal(toolCalls.length, 1);
    assert.equal(toolCalls[0].action, 'write_file');
    assert.equal(toolCalls[0].path, 'pdf_to_text.py');
    assert.ok(toolCalls[0].content.includes('if __name__ == "__main__"'));
    assert.ok(!cleanText.includes('<tool_call>'), 'el tag no debe quedar visible');
});

test('wave 068: sobre JSON truncado por una llave se repara', () => {
    const content = 'print("hola")\n';
    const json = JSON.stringify({ tool: 'write_file', args: { path: 'x.py', content } });
    const raw = '<tool_call>' + json.slice(0, -1); // falta una } de cierre
    const { toolCalls } = parseToolCalls(raw);
    assert.equal(toolCalls.length, 1);
    assert.equal(toolCalls[0].action, 'write_file');
    assert.equal(toolCalls[0].path, 'x.py');
    assert.equal(toolCalls[0].content, content);
});

test('parseToolCalls: JSON suelto se parsea y se oculta del texto visible', () => {
    // Caso real: algunos modelos emiten el tool call sin [TOOL_CALL]/<tool_call>.
    const absolutePath = path.join(path.sep, 'repo', 'demo');
    const text =
        'Voy a revisar el proyecto.\n' +
        `{"action": "list_dir", "args": {"path": ${JSON.stringify(absolutePath)}}}\n` +
        'Después te cuento.';
    const { cleanText, toolCalls } = parseToolCalls(text);
    assert.equal(toolCalls.length, 1);
    assert.equal(toolCalls[0].action, 'list_dir');
    assert.equal(toolCalls[0].path, absolutePath);
    assert.ok(!cleanText.includes('"action"'), 'el JSON del tool call no debe quedar visible');
    assert.ok(cleanText.includes('Voy a revisar el proyecto.'));
    assert.ok(cleanText.includes('Después te cuento.'));
});

test('parseToolCalls: JSON normal sin action/tool se conserva visible', () => {
    const text = 'Config: {"name": "demo", "value": 1}';
    const { cleanText, toolCalls } = parseToolCalls(text);
    assert.equal(toolCalls.length, 0);
    assert.ok(cleanText.includes('"name"'), 'un JSON que no es tool call no se oculta');
});

// ─── preprocessMarkdown: alertas GitHub ───────────────────────────────────────

test('alertas multilinea: bloque completo dentro del div, sin ">" visible', () => {
    const out = preprocessMarkdown('> [!NOTE]\n> Informacion util\n> que sigue.\n\nTexto normal.');
    assert.ok(out.includes('markdown-alert-note'));
    assert.ok(!out.includes('> Informacion'), 'el ">" no debe quedar visible dentro del div');
    assert.ok(!out.includes('> que sigue'), 'las lineas de continuacion deben estar dentro del div');
    assert.ok(out.includes('Informacion util'));
    assert.ok(out.includes('que sigue.'));
    assert.ok(out.includes('Texto normal.'));
    // el div debe cerrarse despues del contenido de la alerta
    assert.ok(out.indexOf('que sigue.</div>') > out.indexOf('Informacion util'));
});

test('alertas: contenido HTML se escapa (sin inyeccion)', () => {
    const out = preprocessMarkdown('> [!NOTE] <img src=x onerror=alert(1)> cuidado');
    assert.ok(out.includes('&lt;img'), 'el HTML crudo debe quedar como texto literal');
    assert.ok(!out.includes('<img'), 'no debe inyectarse la etiqueta img');
    // el texto del atributo queda como literal inofensivo (no es una etiqueta)
    assert.ok(out.includes('onerror=alert(1)'));
});

test('alertas: marcado inline se preserva para marked', () => {
    const out = preprocessMarkdown('> [!TIP] usa **negrita** y `codigo`');
    assert.ok(out.includes('**negrita**'));
    assert.ok(out.includes('`codigo`'));
});

test('alertas: los 5 tipos existen', () => {
    // separadas por lineas en blanco (semantica GitHub: lineas ">" contiguas son un bloque)
    const text = '> [!NOTE] a\n\n> [!TIP] b\n\n> [!IMPORTANT] c\n\n> [!WARNING] d\n\n> [!CAUTION] e';
    const out = preprocessMarkdown(text);
    for (const t of ['note', 'tip', 'important', 'warning', 'caution']) {
        assert.ok(out.includes('markdown-alert-' + t), 'falta tipo ' + t);
    }
});

test('alertas: bloque de cita normal (sin alerta) no se toca', () => {
    const out = preprocessMarkdown('> una cita normal');
    assert.ok(!out.includes('markdown-alert'));
    assert.ok(out.includes('> una cita normal'));
});

// ─── normalizeThinkingTags ────────────────────────────────────────────────────

test('thinking: variantes se normalizan a <think>', () => {
    assert.equal(normalizeThinkingTags('<thinking>x</thinking>'), '<think>x</think>');
    assert.equal(normalizeThinkingTags('<thought>x</thought>'), '<think>x</think>');
    assert.equal(normalizeThinkingTags('&lt;thinking&gt;x&lt;/thinking&gt;'), '<think>x</think>');
    assert.equal(normalizeThinkingTags('&lt;thought&gt;x&lt;/thought&gt;'), '<think>x</think>');
    assert.equal(normalizeThinkingTags('&lt;think&gt;x&lt;/think&gt;'), '<think>x</think>');
});

test('thinking: NO toca bloques de codigo (fences)', () => {
    const code = 'Ejemplo:\n```xml\n<thinking>esto es un ejemplo</thinking>\n<response>hola</response>\n```';
    const out = normalizeThinkingTags(code);
    assert.ok(out.includes('<thinking>esto es un ejemplo</thinking>'), 'el code block no debe tocarse');
    assert.ok(!out.includes('<think>esto es un ejemplo</think>'));
});

test('thinking: NO toca codigo inline', () => {
    const out = normalizeThinkingTags('usa `<thinking>` literal');
    assert.ok(out.includes('`<thinking>`'));
});

test('thinking: mezcla de codigo y texto real', () => {
    const text = '<thinking>razono</thinking>\n```xml\n<thinking>ejemplo</thinking>\n```\nfin';
    const out = normalizeThinkingTags(text);
    assert.ok(out.includes('<think>razono</think>'));
    assert.ok(out.includes('<thinking>ejemplo</thinking>'));
});

// ─── splitThinkingBlocks / stripThinking (wave 015) ──────────────────────────

test('thinking: split separa razonamiento cerrado de la respuesta', () => {
    const out = splitThinkingBlocks('<think>\npienso mucho\n</think>\n\nHola usuario');
    assert.equal(out.thinking, 'pienso mucho');
    assert.equal(out.answer, 'Hola usuario');
});

test('thinking: bloque sin cerrar (streaming) va a thinking', () => {
    const out = splitThinkingBlocks('<think>\nrazonando a medias');
    assert.equal(out.thinking, 'razonando a medias');
    assert.equal(out.answer, '');
});

test('thinking: variantes <thinking> se reconocen', () => {
    const out = splitThinkingBlocks('<thinking>x</thinking>respuesta');
    assert.equal(out.thinking, 'x');
    assert.equal(out.answer, 'respuesta');
});

test('thinking: no extrae tags dentro de fences de codigo', () => {
    const text = 'Ejemplo:\n```xml\n<think>literal</think>\n```\nfin';
    const out = splitThinkingBlocks(text);
    assert.equal(out.thinking, '');
    assert.ok(out.answer.includes('<think>literal</think>'));
});

test('thinking: stripThinking devuelve solo la respuesta', () => {
    assert.equal(stripThinking('<think>interno</think>visible'), 'visible');
    assert.equal(stripThinking('sin razonamiento'), 'sin razonamiento');
});

// ─── escapeHtml ───────────────────────────────────────────────────────────────

test('escapeHtml: escapa entidades', () => {
    assert.equal(escapeHtml('<b>&</b>'), '&lt;b&gt;&amp;&lt;/b&gt;');
    assert.equal(escapeHtml(''), '');
});

test('escapeHtml: escapa comillas para atributos HTML (wave 044)', () => {
    assert.equal(escapeHtml('a"b'), 'a&quot;b');
    assert.equal(escapeHtml("a'b"), 'a&#39;b');
    assert.equal(escapeHtml('" onmouseover="alert(1)'), '&quot; onmouseover=&quot;alert(1)');
});
