/**
 * Proveedor falso con cassettes (record / replay).
 *
 *   node scripts/uitest/fake-provider.mjs --record --dir tests/cassettes --port 4010
 *   node scripts/uitest/fake-provider.mjs --replay --dir tests/cassettes --port 4010
 *
 * Record: responde con el guion y guarda cada request+respuesta como cassette.
 * Replay: sirve el cassette cuyo request coincida; si no hay, responde 409 con
 * el diff (así una regresión de prompt no pasa en silencio).
 *
 * `--lenient` relaja la comparación: ignora el hash y exige sólo el modelo y
 * los `mustContain` grabados (útil mientras el prompt todavía cambia).
 */
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { buildCassette, findCassette, messagesToText, saveCassette } from './cassettes.mjs';

/** Guion por defecto: explora, escribe, y cierra. */
export function defaultScenario(messages) {
    const text = messagesToText(messages);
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

function chunkText(text, size = 48) {
    const out = [];
    for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
    return out;
}

/**
 * Crea el servidor. Devuelve { server, port, close, cassettes } para tests.
 */
export async function createProviderServer(options = {}) {
    const dir = options.dir;
    const mode = options.mode === 'record' ? 'record' : options.replay === false ? 'record' : 'replay';
    const lenient = Boolean(options.lenient);
    const scenario = options.scenario || defaultScenario;
    const delayMs = options.delayMs ?? 5;
    const log = options.log || (() => {});
    const cassettes = [];
    let counter = 0;

    const server = http.createServer((req, res) => {
        const sendJson = (code, obj) => {
            const data = JSON.stringify(obj);
            res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) });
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
                /* body inválido: se graba igual para verlo */
            }
            log({ mode, model: body.model, chars: (body.messages || []).length });

            let text;
            try {
                if (mode === 'record') {
                    text = await scenario(body.messages || [], body);
                    counter++;
                    const cassette = buildCassette({
                        name: `auto-${String(counter).padStart(2, '0')}`,
                        body,
                        chunks: chunkText(text),
                        mustContain: ['[Proyecto Activo VSCode']
                    });
                    if (dir) cassettes.push(await saveCassette(dir, cassette));
                } else {
                    const found = await findCassette(dir, body, { lenient });
                    if (!found.cassette) {
                        sendJson(409, {
                            error:
                                'cassette no encontrada para este request. ' +
                                (found.errors.length
                                    ? `Motivos: ${found.errors.slice(0, 3).join(' | ')}`
                                    : 'El directorio está vacío: grabá primero con --record.')
                        });
                        return;
                    }
                    text = (found.cassette.response.chunks || []).join('');
                }
            } catch (err) {
                sendJson(500, { error: String(err && err.message) });
                return;
            }

            res.writeHead(200, {
                'Content-Type': 'text/event-stream',
                'Cache-Control': 'no-cache',
                Connection: 'keep-alive'
            });
            const chunks = chunkText(text);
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
    const port = server.address().port;
    return {
        server,
        port,
        cassettes,
        close: () => new Promise((resolve) => server.close(() => resolve()))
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
        mode: record ? 'record' : 'replay',
        lenient: args.includes('--lenient'),
        log: (e) => console.error('[fake-provider]', JSON.stringify(e))
    });
    console.log(`fake provider ${record ? 'RECORD' : 'REPLAY'} en http://127.0.0.1:${port}/v1`);
}
