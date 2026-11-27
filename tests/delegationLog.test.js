/**
 * Wave 117 — delegaciones first-class: registro en memoria + sessionId
 * en las tool calls (multi-turno con el subagente OpenCode).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const dlog = require(path.join(__dirname, '..', 'out', 'core', 'delegationLog.js'));
const toolCalls = require(path.join(__dirname, '..', 'out', 'core', 'toolCalls.js'));

test('registro: start → running; end → ok con sesión y chars', () => {
    const id = dlog.startDelegation('explora el repositorio', 'opencode-go/beam-free');
    let log = dlog.getDelegationLog();
    assert.equal(log[0].status, 'running');
    assert.equal(log[0].prompt, 'explora el repositorio');
    dlog.endDelegation(id, 'ok', 'ses_123', 4200);
    log = dlog.getDelegationLog();
    assert.equal(log[0].status, 'ok');
    assert.equal(log[0].sessionID, 'ses_123');
    assert.equal(log[0].chars, 4200);
    assert.ok(log[0].endedAt >= log[0].startedAt);
});

test('registro: máximo 30 entradas (las viejas se descartan)', () => {
    for (let i = 0; i < 40; i++) dlog.startDelegation('tarea ' + i);
    const log = dlog.getDelegationLog();
    assert.equal(log.length, 30);
    assert.ok(log[0].prompt.includes('tarea 3')); // las más viejas ya no están
});

test('endDelegation de un id inexistente no explota', () => {
    dlog.endDelegation('del_inexistente', 'ok');
});

test('HostToolCall: sessionId se mapea desde args (snake y camel)', () => {
    const calls = toolCalls.extractToolCalls(
        '[TOOL_CALL]{"tool":"opencode_delegate","args":{"prompt":"profundiza","session_id":"ses_abc"}}[/END_TOOL]'
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].sessionId, 'ses_abc');
    const camel = toolCalls.extractToolCalls(
        '[TOOL_CALL]{"tool":"opencode_delegate","args":{"prompt":"x","sessionId":"ses_def"}}[/END_TOOL]'
    );
    assert.equal(camel[0].sessionId, 'ses_def');
});
