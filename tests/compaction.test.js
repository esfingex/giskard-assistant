/**
 * Wave 116 — compactación mecánica de historial: digiere turnos viejos
 * preservando el hilo, mantiene tail verbatim, respeta system/primer user.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { digestHistory } = require(path.join(__dirname, '..', 'out', 'core', 'compaction.js'));
const { estimateTokens } = require(path.join(__dirname, '..', 'out', 'core', 'contextWindow.js'));

function mkHistory() {
    return [
        { role: 'system', content: 'Eres un asistente del workspace.' },
        { role: 'user', content: 'Tarea original: construir el parser del vademecum con pdfplumber.' },
        { role: 'assistant', content: 'Reporte 1: ' + 'Detalle técnico largo. '.repeat(80) },
        { role: 'user', content: 'Ahora suma tests para el parser.' },
        { role: 'assistant', content: 'Reporte 2: ' + 'Más detalle largo. '.repeat(80) },
        { role: 'user', content: 'Última pregunta corta: ¿qué falta?' },
        { role: 'assistant', content: 'Falta cerrar el ciclo de corrección.' }
    ];
}

const BUDGET = 600; // tokens: la history completa NO cabe (reportes largos)

test('cabe en budget → byte-idéntico (compactación no toca nada)', () => {
    const h = mkHistory();
    const r = digestHistory(h, 5000);
    assert.deepEqual(r, h);
});

test('no cabe → digiere viejos (marcador) y conserva tail verbatim', () => {
    const r = digestHistory(mkHistory(), BUDGET);
    // system intacto
    assert.equal(r[0].content, 'Eres un asistente del workspace.');
    // primer user (tarea original) intacto
    assert.ok(r.find((m) => m.content.startsWith('Tarea original')).content.includes('pdfplumber'));
    // algún turno viejo quedó digerido con marcador
    const digested = r.filter((m) => m.content.includes('recortado por compactación'));
    assert.ok(digested.length >= 1, 'al menos un turno digerido');
    // el tail reciente (último par) quedó verbatim
    assert.equal(r[r.length - 1].content, 'Falta cerrar el ciclo de corrección.');
    // dentro del budget
    let total = 0;
    for (const m of r) total += estimateTokens(m.content);
    assert.ok(total <= BUDGET, `total ${total} > budget ${BUDGET}`);
});

test('mensajes cortos en la head vieja no se marcan si ya eran cortos', () => {
    const h = [
        { role: 'user', content: 'pregunta corta vieja' },
        { role: 'assistant', content: 'respuesta corta vieja' },
        { role: 'user', content: 'otra más' },
        { role: 'assistant', content: 'ok' }
    ];
    // budget chico pero los mensajes son cortos → nada que digerir, sin marcadores
    const r = digestHistory(h, 400);
    assert.ok(!r.some((m) => m.content.includes('recortado por compactación')));
    assert.deepEqual(r, h);
});

test('si el digest no alcanza, delega en trimHistory (nunca excede budget)', () => {
    const many = [];
    for (let i = 0; i < 40; i++) {
        many.push({ role: 'user', content: 'pregunta ' + i + ' ' + 'detalle. '.repeat(40) });
        many.push({ role: 'assistant', content: 'respuesta ' + i + ' ' + 'salida. '.repeat(40) });
    }
    const r = digestHistory(many, 300);
    let total = 0;
    for (const m of r) total += estimateTokens(m.content);
    assert.ok(total <= 300, `total ${total} excede el budget`);
    // y preserva system/first-user si estaban
    const h2 = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'tarea original X' }, ...many];
    const r2 = digestHistory(h2, 300);
    assert.equal(r2[0].content, 'sys');
    assert.ok(r2.some((m) => m.content.startsWith('tarea original X')));
});

test('historial vacío → vacío sin crash', () => {
    assert.deepEqual(digestHistory([], 100), []);
});
