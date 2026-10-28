/**
 * Giskard Assistant VSCode Extension — Adapter: MCP Server Handlers
 * Copyright (C) 2025-2026 Giskard Project
 */

import * as vscode from 'vscode';
import * as path from 'path';
import * as cp from 'child_process';
import { ConnectionStore, McpTool } from '../core/connectionStore';
import { fetchWithTimeout, execCliCommand } from '../core/api';

export function resolveMcpPath(configPath: string): string {
    if (!configPath) return '';
    if (path.isAbsolute(configPath)) return configPath;
    const folders = vscode.workspace.workspaceFolders;
    if (folders && folders.length > 0) {
        return path.resolve(folders[0].uri.fsPath, configPath);
    }
    return path.resolve(configPath);
}

export async function sendMcpServersList(view: vscode.WebviewView | undefined, store: ConnectionStore) {
    if (!view) return;
    const servers = store.getMcpServers();
    view.webview.postMessage({ type: 'mcpServersLoaded', servers });
}

export async function handleAddMcpServer(
    view: vscode.WebviewView | undefined,
    store: ConnectionStore,
    name: string,
    type: 'docker' | 'stdio' | 'url',
    commandOrUrl: string
) {
    if (!view) return;
    try {
        const id = await store.addMcpServer(name, type, commandOrUrl);
        vscode.window.showInformationMessage(`✓ MCP Server "${name}" saved.`);
        await handleDiscoverMcpTools(view, store, id);
    } catch (err: any) {
        vscode.window.showErrorMessage(`Error adding MCP server: ${err.message}`);
    }
}

export async function handleRemoveMcpServer(
    view: vscode.WebviewView | undefined,
    store: ConnectionStore,
    id: number
) {
    if (!view) return;
    try {
        await store.removeMcpServer(id);
        vscode.window.showInformationMessage(`✓ MCP server removed.`);
        await sendMcpServersList(view, store);
    } catch (err: any) {
        vscode.window.showErrorMessage(`Error removing MCP server: ${err.message}`);
    }
}

export async function handleToggleMcpServer(
    view: vscode.WebviewView | undefined,
    store: ConnectionStore,
    id: number
) {
    if (!view) return;
    try {
        await store.toggleMcpServer(id);
        await sendMcpServersList(view, store);
    } catch (err: any) {
        vscode.window.showErrorMessage(`Error toggling MCP server state: ${err.message}`);
    }
}

export async function handleToggleMcpTool(
    view: vscode.WebviewView | undefined,
    store: ConnectionStore,
    serverId: number,
    toolId: string
) {
    if (!view) return;
    try {
        await store.toggleMcpTool(serverId, toolId);
        await sendMcpServersList(view, store);
    } catch (err: any) {
        vscode.window.showErrorMessage(`Error toggling MCP tool state: ${err.message}`);
    }
}

/** Queries Smithery registry API/CLI for MCP servers */
export async function handleSearchSmitheryRegistry(view: vscode.WebviewView | undefined, query: string) {
    if (!view || !query || !query.trim()) return;
    try {
        const resData: any = await execCliCommand(
            'npx',
            '-y',
            '@smithery/cli',
            'mcp',
            'search',
            query.trim(),
            '--json'
        );
        let results: any[] = [];
        if (resData && resData.success && resData.data) {
            try {
                const parsed = typeof resData.data === 'string' ? JSON.parse(resData.data) : resData.data;
                if (parsed && Array.isArray(parsed.servers)) {
                    results = parsed.servers;
                }
            } catch {}
        }
        view.webview.postMessage({ type: 'smitherySearchResults', query: query.trim(), results });
    } catch (err: any) {
        view.webview.postMessage({
            type: 'smitherySearchResults',
            query: query.trim(),
            error: err.message,
            results: []
        });
    }
}

/** Divide un comando tipo shell en argv sin invocar /bin/sh (evita inyección). */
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

export async function handleDiscoverMcpTools(
    view: vscode.WebviewView | undefined,
    store: ConnectionStore,
    serverId: number
) {
    if (!view) return;
    const server = store.getMcpServers().find((s) => s.id === serverId);
    if (!server) return;

    try {
        let tools: McpTool[] = [];
        const baseUrl = server.commandOrUrl.trim();

        if (baseUrl.startsWith('http')) {
            const cleanUrl = baseUrl.replace(/\/$/, '');

            const openApiRes = await fetchWithTimeout(`${cleanUrl}/openapi.json`, {}, 3000).catch(() => null);
            if (openApiRes && openApiRes.ok) {
                const openApiData: any = await openApiRes.json().catch(() => null);
                if (openApiData && openApiData.info && openApiData.info.description) {
                    const desc = openApiData.info.description;
                    const matches: any[] = Array.from(desc.matchAll(/\[(.*?)\]\((.*?)\)/g));
                    for (const m of matches) {
                        const toolCategory = m[1];
                        const docPath = m[2];
                        const apiPath = docPath.replace('/docs', '/openapi.json');
                        const subRes = await fetchWithTimeout(`${cleanUrl}${apiPath}`, {}, 3000).catch(
                            () => null
                        );
                        if (subRes && subRes.ok) {
                            const subData: any = await subRes.json().catch(() => null);
                            if (subData && subData.paths) {
                                Object.keys(subData.paths).forEach((p) => {
                                    const toolName = p.replace(/^\//, '');
                                    if (toolName) {
                                        tools.push({
                                            id: `${toolCategory}:${toolName}`,
                                            name: `${toolName}`,
                                            description: `Servicio MCP ${toolCategory} (${cleanUrl}/${toolCategory}/${toolName})`,
                                            enabled: true
                                        });
                                    }
                                });
                            }
                        }
                    }
                }

                if (tools.length === 0 && openApiData && openApiData.paths) {
                    Object.keys(openApiData.paths).forEach((p) => {
                        const toolName = p.replace(/^\//, '');
                        if (toolName) {
                            tools.push({
                                id: toolName,
                                name: toolName,
                                description: 'Herramienta MCP OpenAPI',
                                enabled: true
                            });
                        }
                    });
                }
            }

            if (tools.length === 0) {
                const toolsRes = await fetchWithTimeout(`${cleanUrl}/tools`, {}, 3000).catch(() => null);
                if (toolsRes && toolsRes.ok) {
                    const toolsData: any = await toolsRes.json().catch(() => null);
                    if (toolsData && Array.isArray(toolsData.tools)) {
                        tools = toolsData.tools.map((t: any) => ({
                            id: t.name || t.id,
                            name: t.name || 'Tool',
                            description: t.description || 'Herramienta MCP HTTP',
                            enabled: true
                        }));
                    }
                }
            }

            // If HTTP endpoints didn't return tools, query via SSE (Supergateway / MCP SSE transport)
            if (tools.length === 0) {
                tools = await querySseMcpTools(cleanUrl);
            }
        }

        // STDIO JSON-RPC autogeneration: Query live running MCP process over stdin/stdout
        if (tools.length === 0) {
            tools = await queryStdioMcpTools(server.commandOrUrl);
        }

        await store.updateMcpTools(serverId, tools);
        vscode.window.showInformationMessage(
            `✓ ${tools.length} MCP tools discovered dynamically for "${server.name}".`
        );
        await sendMcpServersList(view, store);
    } catch (err: any) {
        vscode.window.showErrorMessage(`Error discovering MCP tools: ${err.message}`);
    }
}

export async function handleTestMcpServer(
    view: vscode.WebviewView | undefined,
    type: string,
    commandOrUrl: string
) {
    if (!view) return;
    const start = Date.now();
    try {
        const cleanUrl = commandOrUrl.trim();

        if (cleanUrl.startsWith('http')) {
            const sseUrl = cleanUrl.endsWith('/sse') ? cleanUrl : `${cleanUrl.replace(/\/$/, '')}/sse`;

            let res = await fetchWithTimeout(
                sseUrl,
                { headers: { Accept: 'text/event-stream' } },
                6000
            ).catch(() => null);
            if (!res || !res.ok) {
                res = await fetchWithTimeout(cleanUrl, {}, 6000).catch(() => null);
            }

            const ms = Date.now() - start;
            if (res && (res.ok || res.status === 200 || res.status === 404)) {
                try {
                    res.body?.cancel();
                } catch {}
                return view.webview.postMessage({ type: 'mcpTested', ok: true, ms });
            }

            return view.webview.postMessage({
                type: 'mcpTested',
                ok: false,
                error: res ? `HTTP ${res.status}` : 'No response from server',
                ms
            });
        } else if (type === 'docker') {
            const resData: any = await execCliCommand('docker', 'ps');
            const ms = Date.now() - start;
            const ok = resData.success;
            view.webview.postMessage({
                type: 'mcpTested',
                ok,
                error: ok ? undefined : resData.error || 'Docker not responding',
                ms
            });
        } else {
            const ms = Date.now() - start;
            view.webview.postMessage({
                type: 'mcpTested',
                ok: true,
                ms
            });
        }
    } catch (err: any) {
        const ms = Date.now() - start;
        view.webview.postMessage({
            type: 'mcpTested',
            ok: false,
            error: err.message,
            ms
        });
    }
}

export function getActiveMcpPromptContext(store: ConnectionStore): string {
    const activeMcpServers = store.getMcpServers().filter((s) => s.isActive);
    if (activeMcpServers.length === 0) return '';

    let text = '[HERRAMIENTAS MCP ACTIVAS EN EL ENTORNO]:\n';
    text += 'Puedes invocar cualquiera de las siguientes herramientas MCP en tu respuesta usando:\n';
    text += '{"tool": "nombre_de_herramienta", "args": {"parametro": "valor"}}\n\n';

    activeMcpServers.forEach((s) => {
        text += `▶ Servidor MCP: ${s.name} [${s.type.toUpperCase()}] (${s.commandOrUrl})\n`;
        if (s.tools && s.tools.length > 0) {
            const enabledTools = s.tools.filter((t) => t.enabled);
            if (enabledTools.length > 0) {
                text += '  Herramientas Habilitadas:\n';
                enabledTools.forEach((t) => {
                    text += `  • ${t.name}: ${t.description}\n`;
                });
            } else {
                text += '  (Acceso a servicios generales del servidor MCP)\n';
            }
        } else {
            text += '  Herramientas Habilitadas: (Acceso a servicios generales)\n';
        }
    });
    return text + '\n';
}
