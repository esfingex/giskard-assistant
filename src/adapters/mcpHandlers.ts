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
