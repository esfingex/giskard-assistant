/**
 * Eval harness — deterministic stub provider.
 *
 * Exists so the HARNESS itself can run in CI: no model, no network, no API
 * key. Each task carries canned `stub` responses; the server picks the one
 * matching the assistant-turn count, which makes multi-step agentic tasks
 * reproducible. This validates the pipeline (transport → loop → checks), not
 * model quality — that is what `--base-url` runs are for.
 */
import { createServer } from 'node:http';

function sseChunk(content, finish) {
    const payload = {
        id: 'chatcmpl-eval',
        object: 'chat.completion.chunk',
        model: 'stub',
        choices: [{ index: 0, delta: { content }, finish_reason: finish || null }]
    };
    return `data: ${JSON.stringify(payload)}\n\n`;
}

export function startStub(tasksById) {
    const server = createServer((req, res) => {
        if (req.method !== 'POST') {
            res.writeHead(404).end('not found');
            return;
        }
        let raw = '';
        req.on('data', (chunk) => {
            raw += chunk;
        });
        req.on('end', () => {
            let body;
            try {
                body = JSON.parse(raw);
            } catch {
                res.writeHead(400).end('bad json');
                return;
            }
            const messages = Array.isArray(body.messages) ? body.messages : [];
            const lastUser = [...messages].reverse().find((m) => m.role === 'user');
            const marker = String(lastUser?.content || '').match(/\[\[EVAL:([a-z0-9-]+)\]\]/i);
            const task = marker ? tasksById[marker[1]] : null;

            if (!task || !Array.isArray(task.stub) || task.stub.length === 0) {
                res.writeHead(404, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: { message: `sin stub para la tarea ${marker?.[1]}` } }));
                return;
            }

            const turn = messages.filter((m) => m.role === 'assistant').length;
            const reply = task.stub[Math.min(turn, task.stub.length - 1)];

            res.writeHead(200, {
                'Content-Type': 'text/event-stream',
                'Cache-Control': 'no-cache',
                Connection: 'keep-alive'
            });
            for (let i = 0; i < reply.length; i += 48) {
                res.write(sseChunk(reply.slice(i, i + 48)));
            }
            res.write(sseChunk('', 'stop'));
            res.write('data: [DONE]\n\n');
            res.end();
        });
    });

    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address();
            resolve({
                baseUrl: `http://127.0.0.1:${port}/v1`,
                close: () => new Promise((r) => server.close(r))
            });
        });
    });
}
