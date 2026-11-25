/**
 * Giskard Assistant VSCode Extension — Adapter: Cliente MCP (SSE/STDIO)
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 061: extraído de mcpHandlers.ts. Descubre tools de un servidor MCP
 * vivo por SSE o por proceso STDIO (JSON-RPC initialize + tools/list).
 * Los handlers de la UI/tree viven en mcpHandlers.ts.
 */

import * as vscode from 'vscode';
import * as cp from 'child_process';
import { McpTool } from '../core/connectionStore';
import { fetchWithTimeout } from '../core/api';

function splitCommandLine(command: string): string[] {
    const parts: string[] = [];
    let current = '';
    let quote: '"' | "'" | null = null;
    for (const ch of (command || '').trim()) {
        if (quote) {
            if (ch === quote) quote = null;
            else current += ch;
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            continue;
        }
        if (/\s/.test(ch)) {
            if (current) {
                parts.push(current);
                current = '';
            }
            continue;
        }
        current += ch;
    }
    if (current) parts.push(current);
    return parts;
}

/** Queries live SSE MCP Server (e.g. Supergateway on http://localhost:3070) over SSE transport in ~130ms */
export async function querySseMcpTools(serverUrl: string): Promise<McpTool[]> {
    const cleanUrl = serverUrl.trim();
    const sseUrl = cleanUrl.endsWith('/sse') ? cleanUrl : `${cleanUrl.replace(/\/$/, '')}/sse`;
    const hostUrl = sseUrl.substring(0, sseUrl.indexOf('/sse'));

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);
    try {
        const response = await fetch(sseUrl, {
            headers: { Accept: 'text/event-stream' },
            signal: controller.signal
        });

        if (!response.ok || !response.body) return [];

        const reader = response.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let sessionPath = '';
        let buffer = '';

        while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            // stream:true evita romper UTF-8 multibyte entre chunks.
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() || '';

            for (const line of lines) {
                if (!line.startsWith('data:')) continue;
                const payload = line.slice(5).trim();
                if (!payload) continue;

                // Endpoint SSE del transporte MCP: /message?sessionId=…
                if (!sessionPath && payload.startsWith('/message?sessionId=')) {
                    sessionPath = payload;
                    const postUrl = `${hostUrl}${sessionPath}`;
                    void fetchWithTimeout(
                        postUrl,
                        {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                jsonrpc: '2.0',
                                id: 1,
                                method: 'initialize',
                                params: {
                                    protocolVersion: '2024-11-05',
                                    capabilities: {},
                                    clientInfo: { name: 'giskard-assistant', version: '4.2.0' }
                                }
                            })
                        },
                        5000
                    ).catch(() => {});
                    continue;
                }

                try {
                    const json = JSON.parse(payload);
                    const postUrl = `${hostUrl}${sessionPath}`;
                    // initialize response → initialized + tools/list inmediato
                    if (json.id === 1 && json.result && sessionPath) {
                        void fetchWithTimeout(
                            postUrl,
                            {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({
                                    jsonrpc: '2.0',
                                    method: 'notifications/initialized'
                                })
                            },
                            5000
                        ).catch(() => {});
                        void fetchWithTimeout(
                            postUrl,
                            {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
                            },
                            5000
                        ).catch(() => {});
                    }
                    // tools/list response → devolver inmediatamente
                    if (json.id === 2 && json.result && Array.isArray(json.result.tools)) {
                        try {
                            await reader.cancel();
                        } catch {
                            /* best-effort */
                        }
                        return json.result.tools.map((t: any) => ({
                            id: t.name || t.id,
                            name: t.name || 'tool',
                            description:
                                t.description || t.title || 'Herramienta MCP autogenerada dinámicamente',
                            enabled: true
                        }));
                    }
                } catch {
                    /* chunk no-JSON (endpoint SSE, ping…) */
                }
            }
        }
    } catch (err) {
        console.warn('[Giskard] Error querying SSE MCP tools:', err);
    } finally {
        clearTimeout(timeout);
    }
    return [];
}

/** Queries live STDIO MCP process via JSON-RPC tools/list to dynamically autogenerate tools list */
export async function queryStdioMcpTools(commandOrUrl: string): Promise<McpTool[]> {
    return new Promise((resolve) => {
        const parts = splitCommandLine(commandOrUrl);
        if (parts.length === 0) return resolve([]);

        let proc: cp.ChildProcess;
        try {
            // shell:false — el comando se ejecuta como argv, no interpretado por
            // /bin/sh. Antes shell:true permitía inyección con `;`, `&&`, `$()`.
            proc = cp.spawn(parts[0], parts.slice(1), {
                shell: false,
                windowsHide: true,
                cwd: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
            });
        } catch {
            return resolve([]);
        }

        let settled = false;
        let buffer = '';
        let initialized = false;
        const settle = (tools: McpTool[]) => {
            if (settled) return;
            settled = true;
            clearTimeout(timeout);
            clearTimeout(initTimer);
            try {
                proc.kill();
            } catch {
                /* ya terminó */
            }
            resolve(tools);
        };

        const send = (payload: Record<string, unknown>) => {
            try {
                proc.stdin?.write(JSON.stringify(payload) + '\n');
            } catch {
                /* stdin cerrado */
            }
        };
        const sendInitializedAndList = () => {
            if (initialized) return;
            initialized = true;
            send({ jsonrpc: '2.0', method: 'notifications/initialized' });
            send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
        };

        const timeout = setTimeout(() => settle([]), 6000);
        // Fallback: algunos servidores no responden a initialize pero aceptan
        // tools/list igualmente. Se envía tras 1.5s si no hubo respuesta.
        const initTimer = setTimeout(sendInitializedAndList, 1500);

        proc.stdout?.on('data', (data: Buffer) => {
            buffer += data.toString('utf-8');
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() || '';
            for (const line of lines) {
                if (!line.trim()) continue;
                try {
                    const json = JSON.parse(line.trim());
                    if (json.id === 1 && json.result) {
                        clearTimeout(initTimer);
                        sendInitializedAndList();
                    }
                    if (json.result && Array.isArray(json.result.tools)) {
                        settle(
                            json.result.tools.map((t: any) => ({
                                id: t.name || t.id,
                                name: t.name || 'tool',
                                description:
                                    t.description || t.title || 'Herramienta MCP autogenerada dinámicamente',
                                enabled: true
                            }))
                        );
                        return;
                    }
                } catch {
                    /* línea no-JSON (logs del servidor) */
                }
            }
        });

        proc.on('error', () => settle([]));
        proc.on('exit', () => settle([]));

        send({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
                protocolVersion: '2024-11-05',
                capabilities: {},
                clientInfo: { name: 'giskard-assistant', version: '4.2.0' }
            }
        });
    });
}
