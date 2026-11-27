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
import { errMsg } from '../core/errMsg';

/** Wave 111: shapes MCP/JSON-RPC (payloads externos sin tipos del proveedor). */
interface McpToolInfo {
    name?: string;
    id?: string;
    description?: string;
    title?: string;
}
interface McpContentPart {
    type?: string;
    text?: string;
    resource?: { text?: string; uri?: string };
}
interface McpJsonRpc {
    id?: number;
    result?: { content?: McpContentPart[]; isError?: unknown; tools?: McpToolInfo[] };
    error?: { message?: unknown };
}

/**
 * Wave 115 (patrón OpenCode mcp/stdio.ts): soporta el prefijo `env K=V ...`
 * en commandOrUrl — el cliente corre con shell:false y sin env propio, así
 * que /usr/bin/env hace de wrapper para inyectar variables del server MCP.
 * Devuelve argv limpio + el mapa de env; sin prefijo, env queda vacío.
 */
export function splitWithEnv(command: string): { argv: string[]; env: Record<string, string> } {
    const argv = splitCommandLine(command);
    const env: Record<string, string> = {};
    if (argv[0] !== 'env') return { argv, env };
    let i = 1;
    while (i < argv.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(argv[i])) {
        const token = argv[i];
        const eq = token.indexOf('=');
        env[token.slice(0, eq)] = token.slice(eq + 1);
        i++;
    }
    return { argv: argv.slice(i), env };
}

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
    // Wave 113: 6s abortaba la primer conexión de servers stdio cuyo npx
    // tenía que descargar el paquete (~30s). Con caché, spawn <1s.
    const timeout = setTimeout(() => controller.abort(), 30000);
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
                        return json.result.tools.map((t: McpToolInfo) => ({
                            id: t.name || t.id || '',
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
        const { argv, env } = splitWithEnv(commandOrUrl);
        if (argv.length === 0) return resolve([]);

        let proc: cp.ChildProcess;
        try {
            // shell:false — el comando se ejecuta como argv, no interpretado por
            // /bin/sh. Antes shell:true permitía inyección con `;`, `&&`, `$()`.
            proc = cp.spawn(argv[0], argv.slice(1), {
                shell: false,
                windowsHide: true,
                cwd: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
                env: { ...process.env, ...env }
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

        const timeout = setTimeout(() => settle([]), 30000); // wave 113: idem, primer npx descarga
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
                    const json = JSON.parse(line.trim()) as McpJsonRpc;
                    if (json.id === 1 && json.result) {
                        clearTimeout(initTimer);
                        sendInitializedAndList();
                    }
                    if (json.result && Array.isArray(json.result.tools)) {
                        settle(
                            json.result.tools.map((t: McpToolInfo) => ({
                                id: t.name || t.id || '',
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

/** Texto plano de un resultado MCP (content blocks → string). */
export function flattenMcpContent(result: unknown): string {
    const res = (result ?? null) as McpJsonRpc['result'] | null;
    const content = res && Array.isArray(res.content) ? res.content : [];
    const parts = content.map((c: McpContentPart) => {
        if (!c) return '';
        if (c.type === 'text') return String(c.text || '');
        if (c.type === 'resource' && c.resource) return String(c.resource.text || c.resource.uri || '');
        return JSON.stringify(c);
    });
    const text = parts.filter(Boolean).join('\n').trim();
    return text || JSON.stringify(result ?? '');
}

export interface McpCallResult {
    ok: boolean;
    text: string;
    error?: string;
}

/** Invoca una tool MCP (stdio o HTTP JSON-RPC). */
export async function callMcpTool(
    server: { type: string; commandOrUrl: string },
    toolName: string,
    args: Record<string, unknown>,
    timeoutMs = 20000
): Promise<McpCallResult> {
    if (!server || !toolName) return { ok: false, text: '', error: 'Servidor o tool vacío.' };
    if (server.type === 'url') return callHttpMcpTool(server.commandOrUrl, toolName, args, timeoutMs);
    return callStdioMcpTool(server.commandOrUrl, toolName, args, timeoutMs);
}

function callStdioMcpTool(
    commandOrUrl: string,
    toolName: string,
    args: Record<string, unknown>,
    timeoutMs: number
): Promise<McpCallResult> {
    return new Promise((resolve) => {
        const { argv, env } = splitWithEnv(commandOrUrl);
        if (argv.length === 0) return resolve({ ok: false, text: '', error: 'Comando MCP vacío.' });

        let proc: cp.ChildProcess;
        try {
            proc = cp.spawn(argv[0], argv.slice(1), {
                shell: false,
                windowsHide: true,
                cwd: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
                env: { ...process.env, ...env }
            });
        } catch (err: unknown) {
            return resolve({ ok: false, text: '', error: String(errMsg(err)) });
        }

        let settled = false;
        let buffer = '';
        const settle = (res: McpCallResult) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            try {
                proc.kill();
            } catch {
                /* ya terminó */
            }
            resolve(res);
        };
        const send = (payload: Record<string, unknown>) => {
            try {
                proc.stdin?.write(JSON.stringify(payload) + '\n');
            } catch {
                /* stdin cerrado */
            }
        };

        const timer = setTimeout(
            () => settle({ ok: false, text: '', error: `Timeout MCP (${Math.round(timeoutMs / 1000)}s)` }),
            timeoutMs
        );

        proc.stdout?.on('data', (data: Buffer) => {
            buffer += data.toString('utf-8');
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() || '';
            for (const line of lines) {
                if (!line.trim()) continue;
                let json: McpJsonRpc;
                try {
                    json = JSON.parse(line.trim()) as McpJsonRpc;
                } catch {
                    continue; // logs del servidor
                }
                if (json.id === 1 && json.result) {
                    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
                    send({
                        jsonrpc: '2.0',
                        id: 2,
                        method: 'tools/call',
                        params: { name: toolName, arguments: args || {} }
                    });
                    continue;
                }
                if (json.id === 2) {
                    if (json.error) {
                        settle({ ok: false, text: '', error: String(json.error.message || json.error) });
                        return;
                    }
                    const isError = Boolean(json.result && json.result.isError);
                    settle({ ok: !isError, text: flattenMcpContent(json.result) });
                    return;
                }
            }
        });

        proc.on('error', (err: unknown) => settle({ ok: false, text: '', error: String(errMsg(err)) }));
        proc.on('exit', (code) => {
            if (!settled) settle({ ok: false, text: '', error: `El servidor MCP salió con código ${code}` });
        });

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

async function callHttpMcpTool(
    url: string,
    toolName: string,
    args: Record<string, unknown>,
    timeoutMs: number
): Promise<McpCallResult> {
    try {
        const res = await fetchWithTimeout(
            url,
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Accept: 'application/json, text/event-stream'
                },
                body: JSON.stringify({
                    jsonrpc: '2.0',
                    id: 1,
                    method: 'tools/call',
                    params: { name: toolName, arguments: args || {} }
                })
            },
            timeoutMs
        );
        const body = await res.text();
        // Respuesta JSON o SSE (`data: {...}`)
        const payloads = body
            .split(/\r?\n/)
            .filter((l) => l.trim())
            .map((l) => {
                const raw = l.startsWith('data:') ? l.slice(5).trim() : l;
                try {
                    return JSON.parse(raw);
                } catch {
                    return null;
                }
            })
            .filter(Boolean) as McpJsonRpc[];
        const hit = payloads.find((p) => p && p.result && p.result.content) || payloads[0];
        if (!hit) return { ok: false, text: '', error: 'Respuesta MCP vacía o no JSON.' };
        if (hit.error) return { ok: false, text: '', error: String(hit.error.message || hit.error) };
        const isError = Boolean(hit.result && hit.result.isError);
        return { ok: !isError, text: flattenMcpContent(hit.result) };
    } catch (err: unknown) {
        return { ok: false, text: '', error: String(errMsg(err)) };
    }
}
