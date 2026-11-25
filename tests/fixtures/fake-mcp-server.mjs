// Servidor MCP mínimo por stdio (JSON-RPC delimitado por líneas).
// Usado por tests/mcpCall.test.js para probar la invocación real.
process.stdin.setEncoding('utf8');
let buffer = '';
process.stdin.on('data', (chunk) => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';
    for (const line of lines) {
        if (!line.trim()) continue;
        let msg;
        try {
            msg = JSON.parse(line);
        } catch {
            continue;
        }
        if (msg.method === 'initialize') {
            process.stdout.write(
                JSON.stringify({
                    jsonrpc: '2.0',
                    id: msg.id,
                    result: {
                        protocolVersion: '2024-11-05',
                        capabilities: { tools: {} },
                        serverInfo: { name: 'fake-mcp', version: '1.0.0' }
                    }
                }) + '\n'
            );
        } else if (msg.method === 'tools/list') {
            process.stdout.write(
                JSON.stringify({
                    jsonrpc: '2.0',
                    id: msg.id,
                    result: {
                        tools: [
                            {
                                name: 'echo',
                                description: 'Devuelve los argumentos',
                                inputSchema: { type: 'object' }
                            }
                        ]
                    }
                }) + '\n'
            );
        } else if (msg.method === 'tools/call') {
            const args = (msg.params && msg.params.arguments) || {};
            process.stdout.write(
                JSON.stringify({
                    jsonrpc: '2.0',
                    id: msg.id,
                    result: { content: [{ type: 'text', text: 'eco:' + JSON.stringify(args) }] }
                }) + '\n'
            );
        }
    }
});
