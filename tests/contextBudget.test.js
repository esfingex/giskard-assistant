/**
 * Tests de regresión del presupuesto de contexto por tokens (wave 1).
 *
 * Usa el output compilado (out/core/contextWindow.js) para testear el código
 * TypeScript real. `npm run verify` compila antes de testear.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

let cw = null;
try {
    cw = require(path.join(__dirname, '..', 'out', 'core', 'contextWindow.js'));
} catch {
    cw = null;
}

const skip = cw ? false : 'requiere `npm run compile` (out/core/contextWindow.js)';

const QUESTION = 'PREGUNTA FINAL: corrige el bug de transporte';
const HEADER = 'SISTEMA '.repeat(5000);

test('messagesTokenCost: suma el coste de todos los mensajes', { skip }, () => {
    const messages = [
        { role: 'system', content: 'a'.repeat(32) },
        { role: 'user', content: 'b'.repeat(64) }
    ];
    const expected =
        cw.estimateTokens(messages[0].content) + cw.estimateTokens(messages[1].content);
    assert.equal(cw.messagesTokenCost(messages), expected);
});

test('messagesTokenCost: lista vacía cuesta 0', { skip }, () => {
    assert.equal(cw.messagesTokenCost([]), 0);
});

test('sliceTextByTokens: recorta desde el inicio sin pasarse del budget', { skip }, () => {
    const text = 'abcdefghij'.repeat(100);
    const out = cw.sliceTextByTokens(text, 20, 'start');
    assert.ok(out.length > 0);
    assert.ok(cw.estimateTokens(out) <= 20);
    assert.ok(text.startsWith(out));
});

test('sliceTextByTokens: recorta desde el final sin pasarse del budget', { skip }, () => {
    const text = 'abcdefghij'.repeat(100);
    const out = cw.sliceTextByTokens(text, 20, 'end');
    assert.ok(out.length > 0);
    assert.ok(cw.estimateTokens(out) <= 20);
    assert.ok(text.endsWith(out));
});

test('fitPromptPreservingQuestion: no toca un prompt que ya cabe', { skip }, () => {
    const prompt = 'corto';
    assert.equal(cw.fitPromptPreservingQuestion(prompt, prompt, 1000), prompt);
});

test('fitPromptPreservingQuestion: conserva la pregunta aunque la cabecera sea enorme', { skip }, () => {
    const full = `${HEADER}\n\n${QUESTION}`;
    const out = cw.fitPromptPreservingQuestion(full, QUESTION, 300);
    assert.ok(out.includes(QUESTION), 'la pregunta del usuario debe sobrevivir');
    assert.ok(cw.estimateTokens(out) <= 300);
    assert.ok(out.startsWith('SISTEMA'), 'se conserva el inicio de la cabecera');
});

test('fitPromptPreservingQuestion: sin coincidencia exacta conserva inicio y final', { skip }, () => {
    const full = `${HEADER}\n\ncola-relevante-de-la-peticion`;
    const out = cw.fitPromptPreservingQuestion(full, 'texto que no aparece', 300);
    assert.ok(out.startsWith('SISTEMA'));
    assert.ok(out.includes('cola-relevante-de-la-peticion'));
    assert.ok(out.includes('contexto intermedio recortado'));
    assert.ok(cw.estimateTokens(out) <= 300);
});

test('fitPromptPreservingQuestion: budget degenerado sigue devolviendo texto', { skip }, () => {
    const out = cw.fitPromptPreservingQuestion(HEADER, QUESTION, 0);
    assert.ok(out.length > 0);
});
