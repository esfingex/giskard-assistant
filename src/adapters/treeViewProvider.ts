/**
 * Giskard Assistant VSCode Extension — Adapter: Sidebar Tree View Provider
 * Copyright (C) 2025-2026 Giskard Project
 */

import * as vscode from 'vscode';
import { ConnectionStore, getModelCapabilities } from '../core/connectionStore';
import type { McpTool } from '../core/connectionStoreTypes';
import { fetchLlmModelsGrouped } from '../core/api';
import { errMsg } from '../core/errMsg';

export class GiskardTreeItem extends vscode.TreeItem {
    constructor(
        public readonly label: string,
        public readonly collapsibleState: vscode.TreeItemCollapsibleState,
        public readonly itemType: 'local-model' | 'remote-conn' | 'memory-bcf' | 'header',
        /** Wave 111: data bag del nodo (Connection/McpServer/temas/modelos — se castea en el uso). */
        public readonly rawData?: unknown
    ) {
        super(label, collapsibleState);
        const rawDataBag = this.rawData as
            | {
                  isEnabled?: unknown;
                  tag?: string;
                  isActive?: unknown;
                  name?: string;
                  url?: string;
                  id?: string | number;
              }
            | undefined;

        if (itemType === 'local-model') {
            const caps = getModelCapabilities(label);
            let badges = '';
            if (caps.thinking) badges += '🧠 ';
            if (caps.tools) badges += '🛠️ ';
            if (caps.vision) badges += '👁️ ';
            if (caps.embedding) badges += '🧩 ';

            const isEnabled = Boolean(rawDataBag?.isEnabled);
            this.description = badges.trim();
            this.iconPath = isEnabled
                ? new vscode.ThemeIcon('check', new vscode.ThemeColor('testing.iconPassed'))
                : new vscode.ThemeIcon('circle-outline');
            this.contextValue = isEnabled ? 'enabledLocalModel' : 'disabledLocalModel';
            this.tooltip = `Model: ${label}\nStatus: ${isEnabled ? '🟢 Active in Chat' : '⚪ Disabled'}`;

            this.command = {
                command: 'giskard-assistant.toggleModelForChat',
                title: 'Toggle Model for Chat',
                arguments: [label]
            };
        } else if (itemType === 'remote-conn') {
            const activeTag = rawDataBag?.tag || 'AI';
            this.description = `[${activeTag.toUpperCase()}]`;
            this.iconPath = rawDataBag?.isActive
                ? new vscode.ThemeIcon('cloud', new vscode.ThemeColor('testing.iconPassed'))
                : new vscode.ThemeIcon('cloud-offline');
            this.contextValue = 'remoteConn';
            this.tooltip = `Connection: ${rawDataBag?.name}\nURL: ${rawDataBag?.url}\nStatus: ${rawDataBag?.isActive ? '🟢 Active' : '⚪ Standby (Click to toggle)'}`;
            this.command = {
                command: 'giskard-assistant.toggleConnectionActive',
                title: 'Toggle Connection Active State',
                arguments: [rawDataBag?.id]
            };
        } else if (itemType === 'memory-bcf') {
            this.description = 'Memoria del backend local';
            this.iconPath = new vscode.ThemeIcon('graph');
        }
    }
}

export class GiskardLocalModelsTreeProvider implements vscode.TreeDataProvider<GiskardTreeItem> {
    private _onDidChangeTreeData: vscode.EventEmitter<GiskardTreeItem | undefined | null | void> =
        new vscode.EventEmitter<GiskardTreeItem | undefined | null | void>();
    readonly onDidChangeTreeData: vscode.Event<GiskardTreeItem | undefined | null | void> =
        this._onDidChangeTreeData.event;

    private activeCapabilityFilter: string = 'all';
    private activeSearchQuery: string = '';

    constructor(private readonly store: ConnectionStore) {}

    refresh(): void {
        this._onDidChangeTreeData.fire();
    }

    setCapabilityFilter(capability: string): void {
        this.activeCapabilityFilter = capability;
        this.refresh();
    }

    setSearchQuery(query: string): void {
        this.activeSearchQuery = query;
        this.refresh();
    }

    getTreeItem(element: GiskardTreeItem): vscode.TreeItem {
        return element;
    }

    async getChildren(element?: GiskardTreeItem): Promise<GiskardTreeItem[]> {
        const enabledModels = this.store.getEnabledModels();

        // If child of a connection group, return models in that group
        const rawEl = element?.rawData as { models?: string[] } | undefined;
        const modelsList = Array.isArray(rawEl) ? ([...rawEl] as string[]) : rawEl?.models;
        if (element && element.itemType === 'header' && Array.isArray(modelsList)) {
            return modelsList.map(
                (m: string) =>
                    new GiskardTreeItem(m, vscode.TreeItemCollapsibleState.None, 'local-model', {
                        isEnabled: enabledModels.includes(m)
                    })
            );
        }

        // Root level: return connection groups
        try {
            const groups = await fetchLlmModelsGrouped();
            if (!groups || groups.length === 0) {
                return [
                    new GiskardTreeItem(
                        'No connections/models detected',
                        vscode.TreeItemCollapsibleState.None,
                        'header'
                    )
                ];
            }

            const filteredGroups: GiskardTreeItem[] = [];

            for (const grp of groups) {
                let matchingModels = grp.models;

                // 1. Filter by Capability
                if (this.activeCapabilityFilter && this.activeCapabilityFilter !== 'all') {
                    matchingModels = matchingModels.filter((m) => {
                        const caps = getModelCapabilities(m);
                        if (this.activeCapabilityFilter === 'reasoning') return caps.thinking;
                        if (this.activeCapabilityFilter === 'tools') return caps.tools;
                        if (this.activeCapabilityFilter === 'vision') return caps.vision;
                        if (this.activeCapabilityFilter === 'embedding') return caps.embedding;
                        if (this.activeCapabilityFilter === 'free') return caps.free; // wave 014
                        return true;
                    });
                }

                // 2. Filter by Search Query
                if (this.activeSearchQuery && this.activeSearchQuery.trim()) {
                    const q = this.activeSearchQuery.toLowerCase().trim();
                    matchingModels = matchingModels.filter((m) => m.toLowerCase().includes(q));
                }

                // Aviso de filtros activos (wave 014): si el grupo queda a 0,
                // NO desaparecer en silencio — mostrarse colapsado con el
                // contador para que el usuario pueda ver por qué falta.
                const filterActive =
                    (this.activeCapabilityFilter && this.activeCapabilityFilter !== 'all') ||
                    Boolean(this.activeSearchQuery && this.activeSearchQuery.trim());

                if (matchingModels.length > 0) {
                    const tagUpper = (grp.connectionTag || 'AI').toUpperCase();
                    const title = `${grp.connectionName} [${tagUpper}] (${matchingModels.length})`;
                    const item = new GiskardTreeItem(
                        title,
                        vscode.TreeItemCollapsibleState.Expanded,
                        'header',
                        {
                            id: grp.connectionId,
                            connectionId: grp.connectionId,
                            connectionName: grp.connectionName,
                            models: matchingModels
                        }
                    );
                    item.iconPath = new vscode.ThemeIcon('server');
                    item.contextValue = 'connectionHeaderGroup';

                    let filterTag = '';
                    if (this.activeCapabilityFilter && this.activeCapabilityFilter !== 'all') {
                        const iconMap: Record<string, string> = {
                            reasoning: '🧠 Reasoning',
                            tools: '🛠️ Tools',
                            vision: '👁️ Vision',
                            embedding: '🧩 Embedding',
                            free: '🎁 Free'
                        };
                        filterTag += iconMap[this.activeCapabilityFilter] || this.activeCapabilityFilter;
                    }
                    if (this.activeSearchQuery && this.activeSearchQuery.trim()) {
                        filterTag += (filterTag ? ' | ' : '') + `🔍 "${this.activeSearchQuery.trim()}"`;
                    }
                    if (filterTag) {
                        item.description = `[Filter: ${filterTag}]`;
                    }

                    filteredGroups.push(item);
                } else if (filterActive) {
                    // Wave 014: un grupo con 0 coincidencias bajo filtro activo
                    // se lista colapsado y griseado (antes: desaparecía entero y
                    // parecía que la conexión se había perdido — ej. NVIDIA NIM
                    // con el filtro 🎁 Free, que no tiene ningún modelo :free).
                    const tagUpper = (grp.connectionTag || 'AI').toUpperCase();
                    const item = new GiskardTreeItem(
                        `${grp.connectionName} [${tagUpper}] (0 de ${grp.models.length} coinciden con el filtro)`,
                        vscode.TreeItemCollapsibleState.None,
                        'header',
                        {
                            id: grp.connectionId,
                            connectionId: grp.connectionId,
                            connectionName: grp.connectionName,
                            models: []
                        }
                    );
                    item.iconPath = new vscode.ThemeIcon('server', new vscode.ThemeColor('disabled'));
                    filteredGroups.push(item);
                }
            }

            if (filteredGroups.length === 0) {
                const msg = `No models match filter (${this.activeCapabilityFilter} / "${this.activeSearchQuery}")`;
                return [new GiskardTreeItem(msg, vscode.TreeItemCollapsibleState.None, 'header')];
            }

            return filteredGroups;
        } catch (err: unknown) {
            return [
                new GiskardTreeItem(
                    `Error loading models: ${errMsg(err)}`,
                    vscode.TreeItemCollapsibleState.None,
                    'header'
                )
            ];
        }
    }
}

export class GiskardRemoteConnsTreeProvider implements vscode.TreeDataProvider<GiskardTreeItem> {
    private _onDidChangeTreeData: vscode.EventEmitter<GiskardTreeItem | undefined | null | void> =
        new vscode.EventEmitter<GiskardTreeItem | undefined | null | void>();
    readonly onDidChangeTreeData: vscode.Event<GiskardTreeItem | undefined | null | void> =
        this._onDidChangeTreeData.event;

    constructor(private readonly store: ConnectionStore) {}

    refresh(): void {
        this._onDidChangeTreeData.fire();
    }

    getTreeItem(element: GiskardTreeItem): vscode.TreeItem {
        return element;
    }

    async getChildren(element?: GiskardTreeItem): Promise<GiskardTreeItem[]> {
        if (element) return [];
        const conns = this.store.getAll();
        if (conns.length === 0) {
            return [
                new GiskardTreeItem(
                    'No saved connection profiles',
                    vscode.TreeItemCollapsibleState.None,
                    'header'
                )
            ];
        }
        return conns.map(
            (c) => new GiskardTreeItem(c.name, vscode.TreeItemCollapsibleState.None, 'remote-conn', c)
        );
    }
}

export class GiskardThemePaletteTreeProvider implements vscode.TreeDataProvider<GiskardTreeItem> {
    private _onDidChangeTreeData: vscode.EventEmitter<GiskardTreeItem | undefined | null | void> =
        new vscode.EventEmitter<GiskardTreeItem | undefined | null | void>();
    readonly onDidChangeTreeData: vscode.Event<GiskardTreeItem | undefined | null | void> =
        this._onDidChangeTreeData.event;

    getTreeItem(element: GiskardTreeItem): vscode.TreeItem {
        return element;
    }

    async getChildren(element?: GiskardTreeItem): Promise<GiskardTreeItem[]> {
        if (element) return [];
        const themes = [
            { label: '🌙 Cyberpunk Dark', icon: 'color-mode', preset: 'purple' },
            { label: '🔮 Deep Neon Glassmorphic', icon: 'symbol-color', preset: 'cyan' },
            { label: '☀️ Clean Studio Light', icon: 'sun', preset: 'white' },
            { label: '🌌 Midnight Emerald', icon: 'sparkle', preset: 'emerald' }
        ];
        return themes.map((t) => {
            const item = new GiskardTreeItem(t.label, vscode.TreeItemCollapsibleState.None, 'header', t);
            item.iconPath = new vscode.ThemeIcon(t.icon);
            item.contextValue = 'themeItem';
            item.command = {
                command: 'giskard-assistant.selectThemeTree',
                title: 'Apply Visual Theme',
                arguments: [t.preset]
            };
            return item;
        });
    }
}

export class GiskardMcpServersTreeProvider implements vscode.TreeDataProvider<GiskardTreeItem> {
    private _onDidChangeTreeData: vscode.EventEmitter<GiskardTreeItem | undefined | null | void> =
        new vscode.EventEmitter<GiskardTreeItem | undefined | null | void>();
    readonly onDidChangeTreeData: vscode.Event<GiskardTreeItem | undefined | null | void> =
        this._onDidChangeTreeData.event;

    constructor(private readonly store: ConnectionStore) {}

    refresh(): void {
        this._onDidChangeTreeData.fire();
    }

    getTreeItem(element: GiskardTreeItem): vscode.TreeItem {
        return element;
    }

    async getChildren(element?: GiskardTreeItem): Promise<GiskardTreeItem[]> {
        if (!element) {
            const servers = this.store.getMcpServers();
            if (servers.length === 0) {
                return [
                    new GiskardTreeItem(
                        'No MCP Servers configured',
                        vscode.TreeItemCollapsibleState.None,
                        'header'
                    )
                ];
            }
            return servers.map((s) => {
                const item = new GiskardTreeItem(
                    s.name,
                    s.tools && s.tools.length > 0
                        ? vscode.TreeItemCollapsibleState.Collapsed
                        : vscode.TreeItemCollapsibleState.None,
                    'header',
                    s
                );
                const totalTools = s.tools ? s.tools.length : 0;
                const activeTools = s.tools ? s.tools.filter((t: McpTool) => t.enabled !== false).length : 0;
                const toolsBadge = totalTools > 0 ? `[${activeTools}/${totalTools} active] ` : '';
                item.description = `${toolsBadge}${s.commandOrUrl}`;
                item.iconPath = s.isActive
                    ? new vscode.ThemeIcon('check', new vscode.ThemeColor('testing.iconPassed'))
                    : new vscode.ThemeIcon('circle-outline');
                item.contextValue = 'mcpServer';

                const tooltip = new vscode.MarkdownString();
                tooltip.appendMarkdown(`**MCP Server:** ${s.name}\n\n`);
                tooltip.appendMarkdown(`- **Type:** \`${s.type.toUpperCase()}\`\n`);
                tooltip.appendMarkdown(`- **Status:** ${s.isActive ? '🟢 Active' : '⚪ Disabled'}\n`);
                tooltip.appendMarkdown(`- **Command/URL:** \`${s.commandOrUrl}\`\n`);
                if (s.tools && s.tools.length > 0) {
                    tooltip.appendMarkdown(`- **Tools Discovered:** ${s.tools.length}\n`);
                }
                item.tooltip = tooltip;
                return item;
            });
        }

        const rawNode = element?.rawData as { id?: string | number; tools?: McpTool[] } | undefined;
        if (rawNode && rawNode.tools) {
            const serverId = rawNode.id;
            const tools = rawNode.tools;
            return tools.map((t: McpTool) => {
                const isEnabled = t.enabled !== false;
                const toolId = t.id || t.name;
                const item = new GiskardTreeItem(t.name, vscode.TreeItemCollapsibleState.None, 'header', {
                    serverId,
                    toolId,
                    tool: t
                });
                item.description = t.description || 'MCP Tool';
                item.iconPath = isEnabled
                    ? new vscode.ThemeIcon('symbol-method', new vscode.ThemeColor('testing.iconPassed'))
                    : new vscode.ThemeIcon('circle-outline');
                item.contextValue = 'mcpTool';

                const tooltip = new vscode.MarkdownString();
                tooltip.appendMarkdown(`**MCP Tool:** \`${t.name}\`\n\n`);
                tooltip.appendMarkdown(`- **Status:** ${isEnabled ? '🟢 Active' : '⚪ Disabled'}\n`);
                tooltip.appendMarkdown(`- **Description:** ${t.description || 'No description provided'}\n`);
                item.tooltip = tooltip;

                item.command = {
                    command: 'giskard-assistant.toggleMcpToolTree',
                    title: 'Enable / Disable MCP Tool',
                    arguments: [{ serverId, toolId }]
                };
                return item;
            });
        }

        return [];
    }
}

export class GiskardFileExclusionsTreeProvider implements vscode.TreeDataProvider<GiskardTreeItem> {
    private _onDidChangeTreeData: vscode.EventEmitter<GiskardTreeItem | undefined | null | void> =
        new vscode.EventEmitter<GiskardTreeItem | undefined | null | void>();
    readonly onDidChangeTreeData: vscode.Event<GiskardTreeItem | undefined | null | void> =
        this._onDidChangeTreeData.event;

    constructor(private readonly store: ConnectionStore) {}

    refresh(): void {
        this._onDidChangeTreeData.fire();
    }

    getTreeItem(element: GiskardTreeItem): vscode.TreeItem {
        return element;
    }

    async getChildren(element?: GiskardTreeItem): Promise<GiskardTreeItem[]> {
        if (element) return [];
        const patterns = this.store.getExclusionPatterns();
        if (patterns.length === 0) {
            return [
                new GiskardTreeItem(
                    'No exclusion patterns configured',
                    vscode.TreeItemCollapsibleState.None,
                    'header'
                )
            ];
        }
        return patterns.map((p) => {
            const item = new GiskardTreeItem(`🚫 ${p}`, vscode.TreeItemCollapsibleState.None, 'header', p);
            item.iconPath = new vscode.ThemeIcon('exclude');
            item.contextValue = 'exclusionPattern';
            item.command = {
                command: 'giskard-assistant.removeExclusionPatternTree',
                title: 'Eliminar Patrón de Exclusión',
                arguments: [p]
            };
            return item;
        });
    }
}
