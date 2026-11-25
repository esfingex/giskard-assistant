/**
 * Proveedor falso con UNA cassette por chat (idea del operador).
 *
 *   node scripts/uitest/fake-provider.mjs --record --dir tests/cassettes --port 4010
 *   node scripts/uitest/fake-provider.mjs --replay --dir tests/cassettes --port 4010
 *
 * La extensión manda `X-Chat-Id` en cada request. El proveedor guarda las
 * respuestas de ese chat EN ORDEN (`turns`) y las reproduce en el mismo orden.
 * Sin hashes por request ni matching: el chat es la unidad.
 *
 * Borrar el chat (🗑️) borra `chat-<id>.json` desde la extensión, si el harness
 * configuró GISKARD_CASSETTE_DIR.
 */
import http from 'node:http';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Guion por defecto: explora, escribe, y cierra. */
export function defaultScenario(messages) {
    const text = (messages || []).map((m) => String((m && m.content) || '')).join('\n');
    if (/OK: el archivo fue escrito|write_file OK/i.test(text)) {
        return 'Listo: creé `pdf_to_text.py` y ya está en el workspace.';
    }
    if (/vademecum_2013\.pdf|listado|--- Página/i.test(text)) {
        return (
            '[TOOL_CALL]' +
            JSON.stringify({
                tool: 'write_file',
                args: {
                    path: 'pdf_to_text.py',
                    content:
                        '#!/usr/bin/env python3\n"""Extrae el texto de un PDF a .txt."""\n' +
                        'import sys\nfrom pathlib import Path\n\n' +
                        'def main():\n    pdf = Path(sys.argv[1] if len(sys.argv) > 1 else "vademecum_2013.pdf")\n' +
                        '    txt = pdf.with_suffix(".txt")\n    import pdfplumber\n' +
                        '    with pdfplumber.open(pdf) as doc:\n' +
                        '        pages = [p.extract_text() or "" for p in doc.pages]\n' +
                        '    txt.write_text("\\n\\n".join(pages), encoding="utf-8")\n' +
                        '    print(f"Listo: {txt}")\n\nif __name__ == "__main__":\n    main()\n'
                }
            }) +
            '[/END_TOOL]'
        );
    }
    return '[TOOL_CALL]' + JSON.stringify({ tool: 'list_dir', args: { path: '.' } }) + '[/END_TOOL]';
}

/** Flujo completo por NÚMERO DE TURNO (no depende del texto del prompt). */
export function fullFlowStep(n, scriptContent = PDF_SCRIPT) {
    if (n === 0) {
        return (
            '[TOOL_CALL]' +
            JSON.stringify({ tool: 'write_file', args: { path: 'pdf_to_txt.py', content: scriptContent } }) +
            '[/END_TOOL]'
        );
    }
    if (n === 1) {
        const venv =
            '[TOOL_CALL]' +
            JSON.stringify({ tool: 'exec', args: { command: 'python3', args: ['-m', 'venv', '.venv'] } }) +
            '[/END_TOOL]';
        const pip =
            '[TOOL_CALL]' +
            JSON.stringify({
                tool: 'exec',
                args: { command: '.venv/bin/pip', args: ['install', 'pdfplumber'] }
            }) +
            '[/END_TOOL]';
        return venv + pip;
    }
    if (n === 2) {
        return (
            '[TOOL_CALL]' +
            JSON.stringify({
                tool: 'exec',
                args: {
                    command: '.venv/bin/python',
                    args: ['pdf_to_txt.py', 'vademecum_2013.pdf']
                }
            }) +
            '[/END_TOOL]'
        );
    }
    return 'Listo: entorno creado, pdfplumber instalado y el PDF convertido a vademecum_2013.txt.';
}

/** Flujo completo: crea el script, el venv, instala y ejecuta el script. */
const PDF_SCRIPT = [
    '#!/usr/bin/env python3',
    '\"\"\"Extrae el texto de un PDF a un .txt (pdfplumber).\"\"\"',
    'import sys',
    'from pathlib import Path',
    '',
    '',
    'def main():',
    '    pdf = Path(sys.argv[1] if len(sys.argv) > 1 else "vademecum_2013.pdf")',
    '    txt = pdf.with_suffix(".txt")',
    '    import pdfplumber',
    '',
    '    pages = []',
    '    with pdfplumber.open(pdf) as doc:',
    '        for i, page in enumerate(doc.pages, 1):',
    '            pages.append("--- Pagina %d ---" % i)',
    '            pages.append(page.extract_text() or "")',
    '    txt.write_text("\\n\\n".join(pages), encoding="utf-8")',
    '    print("Texto guardado en: %s" % txt)',
    '',
    '',
    'if __name__ == "__main__":',
    '    main()',
    ''
].join('\n');

export function fullFlowScenario(messages) {
    const text = (messages || []).map((m) => String((m && m.content) || '')).join('\n');
    if (/Texto guardado en:|--- Pagina 1 ---/.test(text)) {
        return 'Listo: entorno creado, pdfplumber instalado y el PDF convertido a vademecum_2013.txt.';
    }
    if (/exec \.venv\/bin\/pip/.test(text)) {
        return (
            '[TOOL_CALL]' +
            JSON.stringify({
                tool: 'exec',
                args: {
                    command: '.venv/bin/python',
                    args: ['pdf_to_txt.py', 'vademecum_2013.pdf']
                }
            }) +
            '[/END_TOOL]'
        );
    }
    if (/write_file pdf_to_txt\.py/.test(text)) {
        const venv =
            '[TOOL_CALL]' +
            JSON.stringify({ tool: 'exec', args: { command: 'python3', args: ['-m', 'venv', '.venv'] } }) +
            '[/END_TOOL]';
        const pip =
            '[TOOL_CALL]' +
            JSON.stringify({
                tool: 'exec',
                args: { command: '.venv/bin/pip', args: ['install', 'pdfplumber'] }
            }) +
            '[/END_TOOL]';
        return venv + pip;
    }
    const content = PDF_SCRIPT;
    return (
        '[TOOL_CALL]' +
        JSON.stringify({ tool: 'write_file', args: { path: 'pdf_to_txt.py', content } }) +
        '[/END_TOOL]'
    );
}

/** Escenario venv: DOS tool calls en un mismo mensaje (venv + pip). */
export function venvBatchScenario(messages) {
    const text = (messages || []).map((m) => String((m && m.content) || '')).join('\n');
    if (/exec OK: \.venv\/bin\/pip|requirement already satisfied|Successfully installed/i.test(text)) {
        return 'Listo: entorno .venv creado y pdfplumber instalado.';
    }
    const venv =
        '[TOOL_CALL]' +
        JSON.stringify({ tool: 'exec', args: { command: 'python3', args: ['-m', 'venv', '.venv'] } }) +
        '[/END_TOOL]';
    const pip =
        '[TOOL_CALL]' +
        JSON.stringify({
            tool: 'exec',
            args: { command: '.venv/bin/pip', args: ['install', 'pdfplumber'] }
        }) +
        '[/END_TOOL]';
    return venv + pip;
}

/** Escenario MCP: llama a la tool `echo` del servidor falso. */
export function mcpEchoScenario(messages) {
    const text = (messages || []).map((m) => String((m && m.content) || '')).join('\n');
    if (/eco:/.test(text)) return 'Listo: la tool MCP respondió y lo tengo en contexto.';
    return '[TOOL_CALL]' + JSON.stringify({ tool: 'echo', args: { ping: 'hola mcp' } }) + '[/END_TOOL]';
}

/** Escenario para probar el corte de bucles: pide SIEMPRE el mismo exec. */
export function repeatExecScenario() {
    return (
        '[TOOL_CALL]' +
        JSON.stringify({ tool: 'exec', args: { command: 'python3 -m pip install pdfplumber', args: [] } }) +
        '[/END_TOOL]'
    );
}

function chunkText(text, size = 48) {
    const out = [];
    for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
    return out;
}

const chatFile = (dir, id) => path.join(dir, `${id}.json`);

export async function readChatCassette(dir, chatId) {
    try {
        return JSON.parse(await fs.readFile(chatFile(dir, chatId), 'utf8'));
    } catch {
        return null;
    }
}

export async function writeChatCassette(dir, data) {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(chatFile(dir, data.chatId), JSON.stringify(data, null, 2) + '\n', 'utf8');
    return chatFile(dir, data.chatId);
}

/**
 * Servidor. Devuelve { server, port, close, turns } para los tests.
 */
export async function createProviderServer(options = {}) {
    const dir = options.dir;
    const mode = options.mode === 'record' ? 'record' : 'replay';
    const scenario = options.scenario || defaultScenario;
    const delayMs = options.delayMs ?? 5;
    const log = options.log || (() => {});
    const counters = new Map();
    const turns = [];

    const server = http.createServer((req, res) => {
        const sendJson = (code, obj) => {
            const data = JSON.stringify(obj);
            res.writeHead(code, {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(data)
            });
            res.end(data);
        };

        if (req.method === 'GET' && /^\/v1\/models\/?$/.test(req.url || '')) {
            sendJson(200, {
                object: 'list',
                data: [{ id: options.model || 'fake-nim', object: 'model', created: 0, owned_by: 'fake' }]
            });
            return;
        }
        if (req.method !== 'POST' || !/^\/v1\/chat\/completions\/?$/.test(req.url || '')) {
            sendJson(404, { error: 'not found' });
            return;
        }

        let raw = '';
        req.on('data', (c) => (raw += c));
        req.on('end', async () => {
            let body = {};
            try {
                body = JSON.parse(raw || '{}');
            } catch {
                /* se graba igual */
            }
            // `--chat <id>` fija la cassette (replay de un chat ya grabado desde
            // un chat nuevo, que tendría otro id).
            const chatId =
                options.chatId || String(req.headers['x-chat-id'] || 'chat-anon').replace(/[^a-z0-9-]/gi, '');
            const lastText = String((body.messages || []).slice(-1)[0]?.content || '');
            try {
                const fsx = await import('node:fs/promises');
                await fsx.writeFile('/tmp/opencode/lastreq.txt', lastText);
            } catch {
                /* debug best-effort */
            }
            log({
                mode,
                chatId,
                turn: counters.get(chatId) || 0,
                tail: lastText.slice(-160)
            });

            let chunks;
            try {
                if (mode === 'record') {
                    let text;
                    if (options.fullFlow) {
                        const existing = await readChatCassette(dir, chatId);
                        const idx = existing ? existing.turns.length : 0;
                        log({ mode: 'record', chatId, step: idx });
                        text = fullFlowStep(idx);
                    } else {
                        text = await scenario(body.messages || [], body);
                    }
                    chunks = chunkText(text);
                    const cassette = (await readChatCassette(dir, chatId)) || {
                        chatId,
                        model: body.model || '',
                        createdAt: new Date().toISOString(),
                        turns: []
                    };
                    cassette.model = body.model || cassette.model;
                    cassette.turns.push({ chars: (body.messages || []).length, chunks });
                    const file = await writeChatCassette(dir, cassette);
                    turns.push(file);
                } else {
                    const cassette = await readChatCassette(dir, chatId);
                    if (!cassette) {
                        sendJson(409, { error: `cassette no encontrada para ${chatId}` });
                        return;
                    }
                    const idx = counters.get(chatId) || 0;
                    const turn = cassette.turns[idx];
                    if (!turn) {
                        sendJson(409, {
                            error: `cassette ${chatId} agotada: ${idx + 1} request(s) vs ${cassette.turns.length} grabada(s)`
                        });
                        return;
                    }
                    counters.set(chatId, idx + 1);
                    chunks = turn.chunks;
                }
            } catch (err) {
                sendJson(500, { error: String((err && err.message) || err) });
                return;
            }

            res.writeHead(200, {
                'Content-Type': 'text/event-stream',
                'Cache-Control': 'no-cache',
                Connection: 'keep-alive'
            });
            const writeNext = (i) => {
                if (i >= chunks.length) {
                    res.write('data: [DONE]\n\n');
                    res.end();
                    return;
                }
                res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: chunks[i] } }] })}\n\n`);
                setTimeout(() => writeNext(i + 1), delayMs);
            };
            writeNext(0);
        });
    });

    await new Promise((resolve) => server.listen(options.port ?? 4010, '127.0.0.1', resolve));
    return {
        server,
        port: server.address().port,
        turns,
        close: () =>
            new Promise((resolve) => {
                if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
                server.close(() => resolve());
            })
    };
}

// CLI
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
    const args = process.argv.slice(2);
    const flag = (name, fallback) => {
        const i = args.indexOf(`--${name}`);
        return i >= 0 ? args[i + 1] : fallback;
    };
    const record = args.includes('--record');
    const { port } = await createProviderServer({
        dir: flag('dir', 'tests/cassettes'),
        port: Number(flag('port', 4010)),
        chatId: flag('chat', undefined),
        mode: record ? 'record' : 'replay',
        fullFlow: args.includes('--full-flow') || flag('scenario', '') === 'full-flow',
        scenario:
            args.includes('--repeat-exec') || flag('scenario', '') === 'repeat-exec'
                ? repeatExecScenario
                : args.includes('--mcp-echo') || flag('scenario', '') === 'mcp-echo'
                  ? mcpEchoScenario
                  : args.includes('--venv-batch') || flag('scenario', '') === 'venv-batch'
                    ? venvBatchScenario
                    : args.includes('--full-flow') || flag('scenario', '') === 'full-flow'
                      ? fullFlowScenario
                      : undefined,
        log: (e) => console.error('[fake-provider]', JSON.stringify(e))
    });
    console.log(`fake provider ${record ? 'RECORD' : 'REPLAY'} en http://127.0.0.1:${port}/v1`);
}
