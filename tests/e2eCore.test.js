/**
 * Wave 060 — E2E de núcleo: HTTP real + SSE real + loop agéntico real.
 *
 * Levanta un servidor OpenAI-compatible efímero. La primera respuesta pide
 * read_file con rango; el loop ejecuta la tool (fake) y la segunda respuesta
 * devuelve el texto final. No requiere vscode ni servicios externos: corre
 * en `npm test` y por lo tanto en CI.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');

const core = require(path.join(__dirname, '..', 'out', 'core', 'agentLoopCore.js'));
const transport = require(path.join(__dirname, '..', 'out', 'core', 'chatTransport.js'));

let server;
let baseUrl;
const requests = [];

function writeSseSplit(res, payload) {
    const line = `data: ${JSON.stringify(payload)}\n\n`;
    const mid = Math.floor(line.length / 2);
    res.write(line.slice(0, mid));
    res.write(line.slice(mid));
}

function makeServer() {
    return http.createServer((req, res) => {
        let body = '';
        req.on('data', (chunk) => (body += chunk));
        req.on('end', () => {
            const json = JSON.parse(body);
            requests.push(json);
            res.writeHead(200, { 'Content-Type': 'text/event-stream' });

            const hasToolResult = (json.messages || []).some((m) => m.role === 'tool');
            if (!hasToolResult) {
                writeSseSplit(res, {
                    choices: [
                        {
                            delta: {
                                content:
                                    '[TOOL_CALL]{"tool":"read_file","args":{"path":"src/a.ts","start_line":1,"end_line":2}}[/END_TOOL]'
                            }
                        }
                    ]
                });
            } else {
                writeSseSplit(res, { choices: [{ delta: { content: 'listo' } }] });
            }
            res.write('data: [DONE]\n\n');
            res.end();
        });
    });
}

async function streamChat(messages) {
    const res = await fetch(`${baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'fake', messages, stream: true })
    });
    assert.equal(res.ok, true, `HTTP ${res.status}`);

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let text = '';
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        for (const line of lines) {
            if (!line.startsWith('data:')) continue;
            const raw = line.slice(5).trim();
            if (!raw || raw === '[DONE]') continue;
            const delta = transport.parseChatSseData('openai', raw);
            if (delta.error) throw new Error(delta.error);
            if (delta.content) text += delta.content;
        }
    }
    return text;
}

test.before(async () => {
    server = makeServer();
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => {
    server.close();
});

test('wave 060: E2E núcleo — SSE + tool call + segunda vuelta', async () => {
    let executed;
    const result = await core.runAgentLoopCore(
        {
            streamChat,
            execTool: async (call) => {
                executed = call;
                return { ok: true, output: 'File `src/a.ts` (lines 1-2 of 2):\n```\n1: a\n2: b\n```' };
            },
            sink: {}
        },
        {
            initialMessages: [{ role: 'user', content: 'leé src/a.ts' }],
            maxSteps: 4,
            budgetTokens: 8000
        }
    );

    assert.equal(requests.length, 2, 'debe haber dos requests al proveedor');
    assert.equal(executed.action, 'read_file');
    assert.equal(executed.path, 'src/a.ts');
    assert.equal(executed.startLine, 1);
    assert.equal(executed.endLine, 2);

    const second = requests[1].messages;
    assert.ok(second.some((m) => m.role === 'tool' && /File `src\/a\.ts`/.test(m.content)));

    assert.equal(result.produced, true);
    assert.equal(result.finalReply, 'listo');
    assert.equal(result.reason, 'done');
    assert.equal(result.stepsExecuted, 2);
    assert.equal(result.toolRuns.length, 1);
});
