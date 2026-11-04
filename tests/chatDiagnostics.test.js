/**
 * Wave 036 — core/chatDiagnostics.ts: anillo local de eventos del chat.
 * Opt-in real (disabled = no-op), cap del anillo, resumen (TTFB medio,
 * throughput) y formato legible para el canal.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const d = require(path.join(__dirname, '..', 'out', 'core', 'chatDiagnostics.js'));

test('disabled por defecto: recordDiag es no-op y format lo dice', () => {
    d.resetDiagnostics();
    d.setDiagnosticsEnabled(false);
    d.recordDiag({ kind: 'start', model: 'x' });
    assert.equal(d.recentDiag().length, 0);
    assert.match(d.formatDiagnostics(), /deshabilitados/i);
});

test('enabled: eventos en orden, con ms y detalle', () => {
    d.resetDiagnostics();
    d.setDiagnosticsEnabled(true);
    d.recordDiag({ kind: 'start', model: 'm1', provider: 'NVIDIA', detail: 'ventana=128000' });
    d.recordDiag({ kind: 'firstToken', model: 'm1', ms: 2400 });
    d.recordDiag({ kind: 'end', model: 'm1', ms: 8000, detail: 'finish=stop · chars=4000' });
    const events = d.recentDiag();
    assert.equal(events.length, 3);
    assert.equal(events[0].kind, 'start');
    assert.equal(events[1].ms, 2400);
    const formatted = d.formatDiagnostics();
    assert.match(formatted, /TTFB medio: 2400ms/);
    assert.match(formatted, /finish=stop/);
    assert.match(formatted, /throughput estimado: ~500 chars\/s/);
});

test('errores y cancelaciones se registran (error vs info)', () => {
    d.resetDiagnostics();
    d.setDiagnosticsEnabled(true);
    d.recordDiag({ kind: 'error', model: 'm2', detail: 'HTTP 502 — bad gateway' });
    d.recordDiag({ kind: 'info', model: 'm2', detail: 'cancelado por el usuario' });
    const summary = d.formatDiagnostics();
    assert.match(summary, /errores: 1/);
    assert.match(summary, /cancelado por el usuario/);
});

test('anillo: nunca supera 200 eventos (los viejos se descartan)', () => {
    d.resetDiagnostics();
    d.setDiagnosticsEnabled(true);
    for (let i = 0; i < 260; i++) {
        d.recordDiag({ kind: 'info', detail: `e${i}` });
    }
    const events = d.recentDiag(200);
    assert.equal(events.length, 200);
    assert.equal(events[0].detail, 'e60', 'los 60 primeros quedaron fuera');
    assert.equal(events[199].detail, 'e259');
});
