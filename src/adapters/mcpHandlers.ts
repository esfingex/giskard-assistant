/**
 * Giskard Assistant VSCode Extension — Adapter: MCP Server Handlers
 * Copyright (C) 2025-2026 Giskard Project
 */

import * as vscode from 'vscode';
import * as path from 'path';
import { ConnectionStore, McpTool } from '../core/connectionStore';
import { fetchWithTimeout, execCliCommand } from '../core/api';
import { callMcpTool, querySseMcpTools, queryStdioMcpTools } from './mcpClient';
import { appendAppLog } from '../core/appLog';
import { errMsg } from '../core/errMsg';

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
    } catch (err: unknown) {
        vscode.window.showErrorMessage(`Error adding MCP server: ${errMsg(err)}`);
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
    } catch (err: unknown) {
        vscode.window.showErrorMessage(`Error removing MCP server: ${errMsg(err)}`);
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
    } catch (err: unknown) {
        vscode.window.showErrorMessage(`Error toggling MCP server state: ${errMsg(err)}`);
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
    } catch (err: unknown) {
        vscode.window.showErrorMessage(`Error toggling MCP tool state: ${errMsg(err)}`);
    }
}

/** Queries Smithery registry API/CLI for MCP servers */
export async function handleSearchSmitheryRegistry(view: vscode.WebviewView | undefined, query: string) {
    if (!view || !query || !query.trim()) return;
    try {
        const resData = (await execCliCommand(
            'npx',
            '-y',
            '@smithery/cli',
            'mcp',
            'search',
            query.trim(),
            '--json'
        )) as { success?: unknown; data?: unknown };
        let results: unknown[] = [];
        if (resData && resData.success && resData.data) {
            try {
                const parsed = typeof resData.data === 'string' ? JSON.parse(resData.data) : resData.data;
                if (parsed && Array.isArray(parsed.servers)) {
                    results = parsed.servers;
                }
            } catch {}
        }
        view.webview.postMessage({ type: 'smitherySearchResults', query: query.trim(), results });
    } catch (err: unknown) {
        view.webview.postMessage({
            type: 'smitherySearchResults',
            query: query.trim(),
            error: errMsg(err),
            results: []
        });
    }
}

/** Divide un comando tipo shell en argv sin invocar /bin/sh (evita inyección). */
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
                const openApiData = (await openApiRes.json().catch(() => null)) as {
                    info?: { description?: string };
                    paths?: Record<string, unknown>;
                } | null;
                if (openApiData && openApiData.info && openApiData.info.description) {
                    const desc = openApiData.info.description;
                    const matches = Array.from(desc.matchAll(/\[(.*?)\]\((.*?)\)/g));
                    for (const m of matches) {
                        const toolCategory = m[1];
                        const docPath = m[2];
                        const apiPath = docPath.replace('/docs', '/openapi.json');
                        const subRes = await fetchWithTimeout(`${cleanUrl}${apiPath}`, {}, 3000).catch(
                            () => null
                        );
                        if (subRes && subRes.ok) {
                            const subData = (await subRes.json().catch(() => null)) as {
                                paths?: Record<string, unknown>;
                            } | null;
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
                    const toolsData = (await toolsRes.json().catch(() => null)) as {
                        tools?: Array<{ name?: string; id?: string; description?: string }>;
                    } | null;
                    if (toolsData && Array.isArray(toolsData.tools)) {
                        tools = toolsData.tools.map((t) => ({
                            id: t.name || t.id || '',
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
    } catch (err: unknown) {
        vscode.window.showErrorMessage(`Error discovering MCP tools: ${errMsg(err)}`);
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
            const resData = (await execCliCommand('docker', 'ps')) as { success?: unknown; error?: unknown };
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
    } catch (err: unknown) {
        const ms = Date.now() - start;
        view.webview.postMessage({
            type: 'mcpTested',
            ok: false,
            error: errMsg(err),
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

/**
 * Wave 088: invoca una tool MCP. El modelo emite `{"tool":"<nombre>"}` (los
 * nombres vienen listados en el contexto MCP) y el host resuelve a qué
 * servidor activo pertenece. Antes se respondía "tool no soportada".
 */
export async function handleMcpToolCall(
    view: vscode.WebviewView | undefined,
    store: ConnectionStore,
    toolName: string,
    args: Record<string, unknown>,
    id: number
): Promise<void> {
    if (!view) return;
    const name = String(toolName || '').trim();
    const servers = store.getMcpServers().filter((s) => s.isActive);
    const owner = servers.find((s) => (s.tools || []).some((t) => t.enabled && String(t.name) === name));
    if (!owner) {
        view.webview.postMessage({
            type: 'toolMcpResult',
            id,
            tool: name,
            error:
                `Tool MCP '${name}' no encontrada en los servidores activos. ` +
                'Tools disponibles: ' +
                servers.flatMap((s) => (s.tools || []).filter((t) => t.enabled).map((t) => t.name)).join(', ')
        });
        return;
    }
    const res = await callMcpTool(owner, name, args || {});
    appendAppLog(
        `mcp ${owner.name}/${name}: ${res.ok ? 'OK' : 'ERROR'} (${(res.text || res.error || '').length} chars)`
    );
    view.webview.postMessage({
        type: 'toolMcpResult',
        id,
        tool: name,
        server: owner.name,
        output: res.text,
        error: res.ok ? undefined : res.error || 'Error invocando la tool MCP'
    });
}
