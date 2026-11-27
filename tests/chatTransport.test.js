/**
 * Tests de regresión del transporte multi-proveedor (wave 4).
 *
 * Usa el output compilado (out/core/chatTransport.js) para testear el código
 * TypeScript real, no una réplica. `npm run verify` compila antes de testear;
 * si se lanza `npm test` a secas sin build previo, los tests se saltan.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

let transport = null;
try {
    transport = require(path.join(__dirname, '..', 'out', 'core', 'chatTransport.js'));
} catch {
    transport = null;
}

const skip = transport ? false : 'requiere `npm run compile` (out/core/chatTransport.js)';

test('resolveChatEndpoint: Anthropic usa /v1/messages + x-api-key', { skip }, () => {
    const ep = transport.resolveChatEndpoint('https://api.anthropic.com', 'KEY', 'anthropic');
    assert.equal(ep.protocol, 'anthropic');
    assert.equal(ep.url, 'https://api.anthropic.com/v1/messages');
    assert.equal(ep.headers['x-api-key'], 'KEY');
    assert.equal(ep.headers['anthropic-version'], '2023-06-01');
    assert.equal(ep.headers.Authorization, undefined);
});

test('resolveChatEndpoint: Anthropic con /v1 no duplica el prefijo', { skip }, () => {
    const ep = transport.resolveChatEndpoint('https://api.anthropic.com/v1', 'KEY', 'anthropic');
    assert.equal(ep.url, 'https://api.anthropic.com/v1/messages');
});

test('resolveChatEndpoint: Gemini usa el endpoint OpenAI-compatible /v1beta/openai', { skip }, () => {
    const ep = transport.resolveChatEndpoint('https://generativelanguage.googleapis.com', 'KEY', 'gemini');
    assert.equal(ep.protocol, 'gemini-openai');
    assert.equal(ep.url, 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
    assert.equal(ep.headers.Authorization, 'Bearer KEY');
});

test('resolveChatEndpoint: Gemini con /v1beta tampoco duplica el prefijo', { skip }, () => {
    const ep = transport.resolveChatEndpoint(
        'https://generativelanguage.googleapis.com/v1beta',
        'KEY',
        'gemini'
    );
    assert.equal(ep.url, 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
});

test('resolveChatEndpoint: OpenRouter conserva /api/v1 y no es OpenAI directo', { skip }, () => {
    const ep = transport.resolveChatEndpoint('https://openrouter.ai/api/v1', 'KEY', 'openrouter');
    assert.equal(ep.protocol, 'openai');
    assert.equal(ep.url, 'https://openrouter.ai/api/v1/chat/completions');
    assert.equal(ep.directOpenAi, false);
});

test('resolveChatEndpoint: OpenAI oficial detecta directOpenAi', { skip }, () => {
    const ep = transport.resolveChatEndpoint('https://api.openai.com/v1', 'KEY', 'openai');
    assert.equal(ep.url, 'https://api.openai.com/v1/chat/completions');
    assert.equal(ep.directOpenAi, true);
});

test('resolveModelsEndpoint: Anthropic /v1/models con x-api-key', { skip }, () => {
    const ep = transport.resolveModelsEndpoint('https://api.anthropic.com', 'anthropic', 'KEY');
    assert.equal(ep.url, 'https://api.anthropic.com/v1/models');
    assert.equal(ep.headers['x-api-key'], 'KEY');
});

test('resolveModelsEndpoint: Gemini usa la API nativa con ?key=', { skip }, () => {
    const ep = transport.resolveModelsEndpoint('https://generativelanguage.googleapis.com', 'gemini', 'KEY');
    assert.equal(ep.url, 'https://generativelanguage.googleapis.com/models?key=KEY');
});

test('buildChatRequestBody: Anthropic separa system y alterna turnos', { skip }, () => {
    const body = transport.buildChatRequestBody({
        protocol: 'anthropic',
        model: 'claude-sonnet-4',
        messages: [
            { role: 'system', content: 'reglas' },
            { role: 'user', content: 'hola' },
            { role: 'assistant', content: 'qué tal' },
            { role: 'user', content: 'sigue' }
        ],
        stream: true,
        maxTokens: 1024,
        temperature: 0.7
    });
    assert.equal(body.system, 'reglas');
    assert.deepEqual(
        body.messages.map((m) => m.role),
        ['user', 'assistant', 'user']
    );
    assert.equal(body.max_tokens, 1024);
    assert.equal(body.stream, true);
    assert.equal(body.temperature, 0.7);
});

test('buildChatRequestBody: Anthropic thinking fuerza temperature=1', { skip }, () => {
    const body = transport.buildChatRequestBody({
        protocol: 'anthropic',
        model: 'claude-sonnet-4',
        messages: [{ role: 'user', content: 'piensa' }],
        stream: true,
        maxTokens: 4096,
        thinking: true,
        thinkingBudget: 2048
    });
    assert.equal(body.temperature, 1);
    assert.deepEqual(body.thinking, { type: 'enabled', budget_tokens: 2048 });
});

test('buildChatRequestBody: OpenAI reasoning usa max_completion_tokens y omite temperature', { skip }, () => {
    const body = transport.buildChatRequestBody({
        protocol: 'openai',
        model: 'o3-mini',
        messages: [{ role: 'user', content: 'hola' }],
        stream: true,
        maxTokens: 512,
        temperature: 0.7,
        directOpenAi: true
    });
    assert.equal(body.max_completion_tokens, 512);
    assert.equal(body.max_tokens, undefined);
    assert.equal(body.temperature, undefined);
});

test('parseChatSseData: OpenAI content/reasoning/done', { skip }, () => {
    assert.deepEqual(
        transport.parseChatSseData('openai', JSON.stringify({ choices: [{ delta: { content: 'hola' } }] })),
        { content: 'hola', reasoning: undefined }
    );
    assert.deepEqual(
        transport.parseChatSseData(
            'openai',
            JSON.stringify({ choices: [{ delta: { reasoning_content: 'pienso' } }] })
        ),
        { content: undefined, reasoning: 'pienso' }
    );
    assert.deepEqual(transport.parseChatSseData('openai', '[DONE]'), { done: true });
});

test('parseChatSseData: error del proveedor se propaga', { skip }, () => {
    const delta = transport.parseChatSseData(
        'openai',
        JSON.stringify({ error: { message: 'rate limited' } })
    );
    assert.equal(delta.error, 'rate limited');
});

test('parseChatSseData: Anthropic text_delta, thinking_delta y message_stop', { skip }, () => {
    assert.deepEqual(
        transport.parseChatSseData(
            'anthropic',
            JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'hola' } })
        ),
        { content: 'hola' }
    );
    assert.deepEqual(
        transport.parseChatSseData(
            'anthropic',
            JSON.stringify({
                type: 'content_block_delta',
                delta: { type: 'thinking_delta', thinking: 'pienso' }
            })
        ),
        { reasoning: 'pienso' }
    );
    assert.deepEqual(transport.parseChatSseData('anthropic', JSON.stringify({ type: 'message_stop' })), {
        done: true
    });
});

test('parseChatSseData: Anthropic type=error no se confunde con content', { skip }, () => {
    const delta = transport.parseChatSseData(
        'anthropic',
        JSON.stringify({ type: 'error', error: { message: 'overloaded' } })
    );
    assert.equal(delta.error, 'overloaded');
});

test('parseChatCompletionResponse: Anthropic bloques text/thinking', { skip }, () => {
    const parsed = transport.parseChatCompletionResponse('anthropic', {
        content: [
            { type: 'thinking', thinking: 'razono' },
            { type: 'text', text: 'respuesta' }
        ]
    });
    assert.equal(parsed.content, 'respuesta');
    assert.equal(parsed.reasoning, 'razono');
});

test('parseChatCompletionResponse: OpenAI message.content', { skip }, () => {
    const parsed = transport.parseChatCompletionResponse('openai', {
        choices: [{ message: { content: 'respuesta' } }]
    });
    assert.equal(parsed.content, 'respuesta');
});

test('wave 105: opencode.ai recibe User-Agent propio y x-opencode-session', { skip }, () => {
    const ep = transport.resolveChatEndpoint(
        'https://opencode.ai/inference/go/openai/v1',
        'KEY',
        'opencode-go',
        'tab-abc'
    );
    assert.equal(ep.url, 'https://opencode.ai/inference/go/openai/v1/chat/completions');
    assert.equal(ep.headers.Authorization, 'Bearer KEY');
    assert.match(String(ep.headers['User-Agent']), /^giskard-assistant\//);
    assert.equal(ep.headers['x-opencode-session'], 'giskard-tab-abc');

    // Estable por conversación: misma tab → mismo id.
    const again = transport.resolveChatEndpoint(
        'https://opencode.ai/inference/go/openai/v1',
        'KEY',
        'opencode-go',
        'tab-abc'
    );
    assert.equal(again.headers['x-opencode-session'], 'giskard-tab-abc');

    // Sin tab: fallback estable por proceso (no vacío y no cambia).
    const noTab = transport.resolveChatEndpoint('https://opencode.ai/inference/v1', 'KEY', 'opencode');
    const noTab2 = transport.resolveChatEndpoint('https://opencode.ai/inference/v1', 'KEY', 'opencode');
    assert.match(String(noTab.headers['x-opencode-session']), /^giskard-/);
    assert.equal(noTab.headers['x-opencode-session'], noTab2.headers['x-opencode-session']);

    // Otros hosts no se contaminan.
    const nim = transport.resolveChatEndpoint('https://integrate.api.nvidia.com/v1', 'KEY', 'nvidia');
    assert.equal(nim.headers['x-opencode-session'], undefined);
    assert.equal(nim.headers['User-Agent'], undefined);
});
