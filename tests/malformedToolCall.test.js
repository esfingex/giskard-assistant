/**
 * Wave 134 — detección de tool call mal formado (paridad host/webview).
 *
 * Síntoma (log de auditoría 2026-12-18 20:25:44, nemotron-3.5-super-vl-120b
 * por NIM): a "analiza el proyecto" el modelo contestó con una sopa de tags
 * arg_key/arg_value/arg_type y un cierre huérfano. Ningún parser la entendió
 * y el chat la mostró cruda como si fuera la respuesta final.
 *
 * La sopa de este archivo es la transcripción literal del log. Regla del
 * proyecto: verificar los parsers con outputs reales del modelo.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');

const { extractToolCalls, looksLikeMalformedToolCall } = require(path.join(__dirname, '..', 'out', 'core', 'toolCalls.js'));

const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'media', 'chatToolParser.js'), 'utf8'), sandbox);
const webParse = (text) => vm.runInContext(`parseToolCalls(${JSON.stringify(text)})`, sandbox);

// Transcripción literal (el log colapsa los espacios en blanco).
const SOUP_FROM_LOG =
    '<arg_value>[]</arg_value><arg_key>tool</arg_key><arg_value>listar el directorio raíz del proyecto</arg_value>' +
    '<arg_value>{"path": "."}</arg_value><arg_key>name</arg_key><arg_type>list_dir</arg_type> </tool_call>';
// La misma sopa tal como llega en el stream: un tag por línea.
const SOUP_STREAM = SOUP_FROM_LOG.replace(/></g, '>\n<').replace('<arg_type> <', '<arg_type>\n<');

test('la sopa real del log no es parseable: 0 llamadas en host y webview (el hueco que motiva la wave)', () => {
    assert.deepEqual(extractToolCalls(SOUP_FROM_LOG), []);
    // El array del webview nace en otro realm (vm): se compara por contenido.
    assert.equal(webParse(SOUP_FROM_LOG).toolCalls.length, 0);
});

test('host: la sopa real se reconoce como tool call mal formado', () => {
    assert.equal(looksLikeMalformedToolCall(SOUP_FROM_LOG), true);
    assert.equal(looksLikeMalformedToolCall(SOUP_STREAM), true, 'los saltos línea no diluyen la señal');
});

test('host: una variante GLM sin arg_key (valor suelto) también se marca', () => {
    assert.deepEqual(extractToolCalls('<tool_call>list_dir<arg_value>.</arg_value></tool_call>'), []);
    assert.equal(looksLikeMalformedToolCall('<tool_call>list_dir<arg_value>.</arg_value></tool_call>'), true);
});

test('host: con llamadas parseadas no hay nada mal formado', () => {
    const valid = '[TOOL_CALL] {"tool":"list_dir","args":{"path":"src"}} [/END_TOOL]';
    assert.equal(extractToolCalls(valid).length, 1);
    assert.equal(looksLikeMalformedToolCall(valid, 1), false);
});

test('host: prosa que explica el formato NO se marca (el peso está en la prosa)', () => {
    const prose =
        'Para leer un archivo, la respuesta lleva un bloque con el JSON de la tool. ' +
        'El formato es <tool_call>{"action": "read_file", "path": "src/main.py"}</tool_call> ' +
        'y el asistente lo ejecuta después de tu aprobación.';
    assert.equal(looksLikeMalformedToolCall(prose), false);
    assert.equal(looksLikeMalformedToolCall('Respuesta normal sin tags.'), false);
    assert.equal(looksLikeMalformedToolCall(''), false);
    assert.equal(looksLikeMalformedToolCall('   \n  '), false);
});

test('host: un bloque de ejemplo entre prosa no se marca aunque su JSON sea un placeholder', () => {
    const prose =
        'Usa este formato exacto para cada herramienta que necesites:\n\n' +
        '[TOOL_CALL]{"tool":"<nombre>","args":{<argumentos>}}[/END_TOOL]\n\n' +
        'No escribas texto alrededor del bloque. Si necesitás varias herramientas, emití un bloque por cada una.';
    assert.equal(extractToolCalls(prose).length, 0, 'el placeholder no es JSON: no se ejecuta nada');
    assert.equal(looksLikeMalformedToolCall(prose), false);
});

test('webview: parseToolCalls marca la sopa real y deja limpio el flag con prosa o con llamadas válidas', () => {
    const soup = webParse(SOUP_STREAM);
    assert.equal(soup.toolCalls.length, 0);
    assert.equal(soup.malformed, true, 'la sopa del stream se marca');
    assert.equal(webParse(SOUP_FROM_LOG).malformed, true);

    assert.equal(webParse('Respuesta normal sin tags.').malformed, false);
    assert.equal(webParse('El formato es <tool_call>{"action": "read_file"}</tool_call> con el JSON.').malformed, false);

    const valid = webParse('Voy a listar el directorio.\n[TOOL_CALL] {"tool":"list_dir","args":{"path":"."}} [/END_TOOL]');
    assert.equal(valid.toolCalls.length, 1);
    assert.equal(valid.malformed, false);

    // Gramática nativa GLM bien formada (wave 110): se parsea, no es "mal formada".
    const glm = webParse('<tool_call>list_dir\n<arg_key>path</arg_key>\n<arg_value>.</arg_value>\n</tool_call>');
    assert.equal(glm.toolCalls.length, 1);
    assert.equal(glm.malformed, false);
});
