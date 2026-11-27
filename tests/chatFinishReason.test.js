/**
 * Wave 032 — finish_reason por protocolo: 'length'/'max_tokens' = el
 * proveedor cortó al tope de salida y HAY que decirlo (antes el texto
 * simplemente quedaba truncado sin explicación).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const transport = require(path.join(__dirname, '..', 'out', 'core', 'chatTransport.js'));

test('OpenAI-compat: finish_reason del chunk final viaja en delta.finish', () => {
    const delta = transport.parseChatSseData(
        'openai',
        JSON.stringify({ choices: [{ delta: {}, finish_reason: 'length' }] })
    );
    assert.equal(delta.finish, 'length');
    assert.ok(!delta.done, 'sin [DONE] el stream no se da por cerrado aún');
});

test('Anthropic: message_delta.stop_reason max_tokens → finish', () => {
    const delta = transport.parseChatSseData(
        'anthropic',
        JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'max_tokens', stop_sequence: null } })
    );
    assert.equal(delta.finish, 'max_tokens');
    assert.ok(!delta.done, 'message_delta no marca done (eso lo hace message_stop)');
});

test('stop normal end_turn también viaja — el caller decide qué avisar', () => {
    const open = transport.parseChatSseData(
        'openai',
        JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })
    );
    const anthro = transport.parseChatSseData(
        'anthropic',
        JSON.stringify({
            type: 'message_delta',
            delta: { stop_reason: 'end_turn' },
            usage: { output_tokens: 10 }
        })
    );
    assert.equal(open.finish, 'stop');
    assert.equal(anthro.finish, 'end_turn');
});

test('el resto del parseo no cambia: contenido y done siguen igual', () => {
    const content = transport.parseChatSseData(
        'openai',
        JSON.stringify({ choices: [{ delta: { content: 'hola' } }] })
    );
    assert.equal(content.content, 'hola');
    assert.equal(content.finish, undefined);
    assert.equal(transport.parseChatSseData('openai', '[DONE]').done, true);
});
