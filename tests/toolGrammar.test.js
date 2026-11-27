/**
 * Wave 110 — scanner de gramáticas nativas de tool calls (DSML/GLM).
 *
 * Síntoma en vivo: DeepSeek/GLM narraban "Let me read the plan file first.",
 * emitían el call en SU gramática (texto) y el turno moría sin ejecutar:
 * extractToolCalls sólo hablaba [TOOL_CALL]{JSON} y JSON suelto.
 *
 * Los literales de gramática se arman por concatenación (mismo lema del
 * scanner: la gramática cruda no vive en este archivo).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const toolCalls = require(path.join(root, 'out', 'core', 'toolCalls.js'));
const toolGrammar = require(path.join(root, 'out', 'core', 'toolGrammar.js'));

const T = '<' + 'tool_call' + '>';
const TC = '</' + 'tool_call' + '>';
const AK = '<' + 'arg_key' + '>';
const AKE = '</' + 'arg_key' + '>';
const AV = '<' + 'arg_value' + '>';
const AVE = '</' + 'arg_value' + '>';
const BAR = '\uFF5C'; // ｜ fullwidth — la que usa DSML de verdad
const PIPE = '|';

function dsmlInvoke(name, params, close) {
    const body = params
        .map(
            ([k, v]) =>
                '<' +
                BAR +
                'DSML' +
                BAR +
                'parameter name="' +
                k +
                '">' +
                v +
                '</' +
                BAR +
                'DSML' +
                BAR +
                'parameter>'
        )
        .join('\n');
    return (
        '<' +
        BAR +
        'DSML' +
        BAR +
        'invoke name="' +
        name +
        '">' +
        (body ? '\n' + body + '\n' : '') +
        '</' +
        BAR +
        'DSML' +
        BAR +
        'invoke>' +
        (close === false ? '' : '')
    );
}

test('DSML: un invoke con parámetros → call ejecutable', () => {
    const text =
        'Voy a leer el plan.\n' + dsmlInvoke('read_file', [['path', '.planning/waves/wave_109.md']]) + '\n';
    const calls = toolCalls.extractToolCalls(text);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].action, 'read_file');
    assert.equal(calls[0].path, '.planning/waves/wave_109.md');
});

test('DSML: variante ASCII (pipe normal) también parsea', () => {
    const name = 'read_file';
    const body =
        '<' +
        PIPE +
        'DSML' +
        PIPE +
        'invoke name="' +
        name +
        '"><' +
        PIPE +
        'DSML' +
        PIPE +
        'parameter name="path">a.md</' +
        PIPE +
        'DSML' +
        PIPE +
        'parameter></' +
        PIPE +
        'DSML' +
        PIPE +
        'invoke>';
    const calls = toolCalls.extractToolCalls(body);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].action, 'read_file');
    assert.equal(calls[0].path, 'a.md');
});

test('DSML: start_line numérico llega como número', () => {
    const text = dsmlInvoke('read_file', [
        ['path', 'out/x.js'],
        ['start_line', '10'],
        ['end_line', '20']
    ]);
    const calls = toolCalls.extractToolCalls(text);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].startLine, 10);
    assert.equal(calls[0].endLine, 20);
});

test('GLM nativo: nombre tras el tag + pares arg_key/arg_value', () => {
    const text =
        'Leo el archivo.\n' +
        T +
        '\nread_file\n' +
        AK +
        'path' +
        AKE +
        '\n' +
        AV +
        'src/main.py' +
        AVE +
        '\n' +
        TC;
    const calls = toolCalls.extractToolCalls(text);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].action, 'read_file');
    assert.equal(calls[0].path, 'src/main.py');
});

test('GLM nativo glm4.7/5: sin newline entre nombre y primer arg', () => {
    const text = T + 'read_file' + AK + 'path' + AKE + AV + 'a.py' + AVE + TC;
    const calls = toolCalls.extractToolCalls(text);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].path, 'a.py');
});

test('GLM paralelo: dos calls consecutivos → dos calls', () => {
    const one = T + 'read_file\n' + AK + 'path' + AKE + AV + 'a.py' + AVE + TC;
    const two = T + 'list_dir\n' + AK + 'path' + AKE + AV + 'src' + AVE + TC;
    const calls = toolCalls.extractToolCalls(one + '\n' + two);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].action, 'read_file');
    assert.equal(calls[1].action, 'list_dir');
});

test('GLM sin cierre (corte finish_reason=length) se recupera', () => {
    const text = 'sigo...\n' + T + 'read_file\n' + AK + 'path' + AKE + AV + 'plan.md' + AVE;
    const calls = toolCalls.extractToolCalls(text);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].path, 'plan.md');
});

test('GLM cero-argumentos: nombre directo al cierre', () => {
    const calls = toolCalls.extractToolCalls(T + 'get_time' + TC);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].action, 'get_time');
});

test('JSON envuelto en el tag GLM (formato de promptBuilder) ejecuta host-side', () => {
    const text = T + '{"tool":"read_file","args":{"path":"x.ts"}}' + TC;
    const calls = toolCalls.extractToolCalls(text);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].action, 'read_file');
    assert.equal(calls[0].path, 'x.ts');
});

test('Regresión: los formatos existentes siguen funcionando', () => {
    const bracket = toolCalls.extractToolCalls(
        '[TOOL_CALL]{"tool":"read_file","args":{"path":"b.py"}}[/END_TOOL]'
    );
    assert.equal(bracket.length, 1);
    assert.equal(bracket[0].path, 'b.py');
    const bare = toolCalls.extractToolCalls('texto previo {"tool":"list_dir","args":{"path":"src"}} texto');
    assert.equal(bare.length, 1);
    assert.equal(bare[0].action, 'list_dir');
});

test('Sin falsos positivos: prosa y tags vacíos no producen calls', () => {
    assert.deepEqual(toolCalls.extractToolCalls('Texto cualquiera sin nada.'), []);
    assert.deepEqual(toolCalls.extractToolCalls(''), []);
    assert.deepEqual(toolCalls.extractToolCalls(T + TC), []);
});

test('Dedup: el mismo call repetido cae una vez', () => {
    const one = dsmlInvoke('read_file', [['path', 'same.md']]);
    const calls = toolCalls.extractToolCalls(one + '\n' + one);
    assert.equal(calls.length, 1);
});

test('hasNativeGrammar detecta gramática sin extraer', () => {
    assert.equal(toolGrammar.hasNativeGrammar(dsmlInvoke('read_file', [['path', 'x']])), true);
    assert.equal(toolGrammar.hasNativeGrammar(T + 'get_time' + TC), true);
    assert.equal(toolGrammar.hasNativeGrammar('nada que ver'), false);
});

test('Webview (media/chatToolParser.js): DSML y GLM nativo generan pills', () => {
    const sandbox = { console };
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(root, 'media', 'chatToolParser.js'), 'utf8'), sandbox);
    const parser = sandbox.parseToolCalls || (sandbox.exports && sandbox.exports.parseToolCalls);
    assert.ok(parser, 'parseToolCalls debe existir en el sandbox');
    const dsml = parser('leo el plan ' + dsmlInvoke('read_file', [['path', 'plan.md']]));
    assert.equal(dsml.toolCalls.length, 1);
    assert.equal(dsml.toolCalls[0].action, 'read_file');
    assert.equal(dsml.toolCalls[0].path, 'plan.md');
    assert.ok(!dsml.cleanText.includes('DSML'), 'el bloque DSML se limpia del texto visible');
    const glm = parser(T + 'read_file\n' + AK + 'path' + AKE + '\n' + AV + 'a.py' + AVE + TC);
    assert.equal(glm.toolCalls.length, 1);
    assert.equal(glm.toolCalls[0].path, 'a.py');
});
