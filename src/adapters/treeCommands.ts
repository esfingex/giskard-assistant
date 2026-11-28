/**
 * Giskard Assistant VSCode Extension — Adapter: Comandos de Árboles (modelos, exclusiones, tema)
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Extraída de extension.ts. Comandos: addExclusionPatternTree,
 * removeExclusionPatternTree, selectThemeTree, removeLocalModelTree,
 * toggleModelForChat, filterCapabilities, searchModels, refreshTree.
 */

import * as vscode from 'vscode';

/** Wave 111: argumento de TreeItem para los comandos de modelos. */
type TreeArg = {
    label?: string | { label?: string };
    rawData?: string | { name?: string; model?: string };
    id?: string;
};
import { clearNvidiaModelCache } from '../core/providers/nvidiaProvider';
import { getClientId, getConnectorUrl } from '../core/api';
import { ConnectionStore } from '../core/connectionStore';
import { EventBus } from '../core/eventBus';
import { fetchOpenRouterFreeModels } from '../core/providers/openrouterProvider';
import { OPENROUTER_PROVIDER_TAG } from '../core/providerCatalog';
import { planFreePreset } from './freePreset';
import { GiskardChatWebviewProvider } from './chatWebview';
import { GiskardModelSettingsWebviewProvider } from './modelSettingsWebview';
import {
    GiskardLocalModelsTreeProvider,
    GiskardRemoteConnsTreeProvider,
    GiskardFileExclusionsTreeProvider
} from './treeViewProvider';

export interface TreeCommandsContext {
    store: ConnectionStore;
    localModelsTree: GiskardLocalModelsTreeProvider;
    remoteConnsTree: GiskardRemoteConnsTreeProvider;
    fileExclusionsTree: GiskardFileExclusionsTreeProvider;
    modelSettingsProvider: GiskardModelSettingsWebviewProvider;
    provider: GiskardChatWebviewProvider;
}

export function registerTreeCommands(ctx: TreeCommandsContext): vscode.Disposable[] {
    const { store, localModelsTree, remoteConnsTree, fileExclusionsTree, modelSettingsProvider, provider } =
        ctx;

    return [
        vscode.commands.registerCommand('giskard-assistant.addExclusionPatternTree', async () => {
            const pattern = await vscode.window.showInputBox({
                prompt: 'Exclusion Pattern or Gitignore',
                placeHolder: 'e.g. *.log or build/'
            });
            if (!pattern) return;

            const current = store.getExclusionPatterns();
            if (!current.includes(pattern)) {
                current.push(pattern);
                await store.saveExclusionPatterns(current);
                fileExclusionsTree.refresh();
                provider.postMessage({ type: 'exclusionPatternsLoaded', patterns: current });
                vscode.window.showInformationMessage(`✓ Pattern "${pattern}" added to exclusions.`);
            }
        }),
        vscode.commands.registerCommand(
            'giskard-assistant.removeExclusionPatternTree',
            async (arg: TreeArg | string | undefined) => {
                const pattern =
                    typeof arg === 'string'
                        ? arg
                        : String(arg?.rawData || arg?.label || '').replace(/^🚫\s*/, '');
                if (!pattern) return;
                let current = store.getExclusionPatterns();
                current = current.filter((p) => p !== pattern);
                await store.saveExclusionPatterns(current);
                fileExclusionsTree.refresh();
                provider.postMessage({ type: 'exclusionPatternsLoaded', patterns: current });
                vscode.window.showInformationMessage(`✓ Pattern "${pattern}" removed from exclusions.`);
            }
        ),
        vscode.commands.registerCommand('giskard-assistant.selectThemeTree', async (themeLabel: string) => {
            if (!themeLabel) return;
            provider.postMessage({ type: 'selectTheme', theme: themeLabel });
            vscode.window.showInformationMessage(`🎨 Visual theme applied: ${themeLabel}`);
        }),
        vscode.commands.registerCommand(
            'giskard-assistant.removeLocalModelTree',
            async (arg: TreeArg | string | undefined) => {
                let modelName = '';
                if (typeof arg === 'string') {
                    modelName = arg;
                } else if (arg && typeof arg === 'object') {
                    modelName =
                        typeof arg.label === 'string'
                            ? arg.label
                            : typeof arg.rawData === 'string'
                              ? arg.rawData
                              : '';
                }
                if (!modelName) return;

                const choice = await vscode.window.showWarningMessage(
                    `Remove or unload model '${modelName}'?`,
                    'Remove from Active List',
                    'Delete Ollama Model (ollama rm)'
                );
                if (!choice) return;

                if (choice === 'Delete Ollama Model (ollama rm)') {
                    const terminal = vscode.window.createTerminal(`Ollama Rm ${modelName}`);
                    terminal.sendText(`ollama rm ${modelName}`);
                }

                await store.removeEnabledModel(modelName);
                localModelsTree.refresh();
                modelSettingsProvider.refresh();
                await provider.refreshState();
                vscode.window.showInformationMessage(`✓ Model '${modelName}' removed.`);
            }
        ),
        vscode.commands.registerCommand(
            'giskard-assistant.toggleModelForChat',
            async (arg: TreeArg | string | undefined) => {
                let modelName = '';
                if (typeof arg === 'string') {
                    modelName = arg;
                } else if (arg && typeof arg === 'object') {
                    if (typeof arg.label === 'string') {
                        modelName = arg.label;
                    } else if (arg.label && typeof arg.label.label === 'string') {
                        modelName = arg.label.label;
                    } else if (typeof arg.rawData === 'string') {
                        modelName = arg.rawData;
                    } else if (arg.rawData && typeof arg.rawData.name === 'string') {
                        modelName = arg.rawData.name;
                    } else if (arg.rawData && typeof arg.rawData.model === 'string') {
                        modelName = arg.rawData.model;
                    } else if (typeof arg.id === 'string') {
                        modelName = arg.id;
                    }
                }
                if (!modelName) return;

                // Wave 019: un modelo bloqueado por 404 de cuenta no se puede
                // habilitar en silencio. Se ofrece reactivarlo explícitamente
                // (tras renovar la API key) o cancelar.
                if (store.isModelUnavailable(modelName)) {
                    const choice = await vscode.window.showWarningMessage(
                        `El modelo '${modelName}' está bloqueado: el proveedor lo rechazó para tu cuenta/API key (404).\n\n` +
                            `Si ya renovaste la API key o el proveedor lo reactivó, puedes desbloquearlo y habilitarlo.`,
                        { modal: true },
                        'Reactivar y habilitar'
                    );
                    if (choice !== 'Reactivar y habilitar') return;
                    await store.clearUnavailableModel(modelName);
                    localModelsTree.refresh();
                }

                const isNowEnabled = await store.toggleModelEnabled(modelName);
                const enabledList = store.getEnabledModels();

                provider.postMessage({ type: 'setEnabledModels', enabledModels: enabledList });
                await provider.refreshState();
                localModelsTree.refresh();
                modelSettingsProvider.refresh();
                EventBus.instance.fire('modelsUpdated');

                const statusStr = isNowEnabled ? 'enabled 🟢 for Chat' : 'disabled ⚪ from Chat';
                vscode.window.showInformationMessage(`✓ Model '${modelName}' ${statusStr}.`);
            }
        ),
        vscode.commands.registerCommand('giskard-assistant.filterCapabilities', async () => {
            const pick = await vscode.window.showQuickPick(
                [
                    { label: '🧠 Deep Reasoning / Thinking', key: 'reasoning' },
                    { label: '🛠️ Tools & Coder', key: 'tools' },
                    { label: '👁️ Multimodal Vision', key: 'vision' },
                    { label: '🧩 Vectors & Embeddings', key: 'embedding' },
                    { label: '🎁 Free Tier (modelos con sufijo :free)', key: 'free' },
                    { label: '✨ All Models (No Filter)', key: 'all' }
                ],
                { placeHolder: 'Select capability to filter models tree' }
            );
            if (pick) {
                localModelsTree.setCapabilityFilter(pick.key);
                vscode.window.showInformationMessage(`✓ Capability filter active: ${pick.label}`);
            }
        }),
        vscode.commands.registerCommand('giskard-assistant.searchModels', async () => {
            const query = await vscode.window.showInputBox({
                prompt: 'Search models by name or term (leave empty to clear)',
                placeHolder: 'e.g. qwen, r1, llama, gpt-4o'
            });
            if (query !== undefined) {
                localModelsTree.setSearchQuery(query);
                if (query.trim()) {
                    vscode.window.showInformationMessage(`🔍 Tree filtered by: "${query}"`);
                } else {
                    vscode.window.showInformationMessage(`🔍 Search filter cleared.`);
                }
            }
        }),
        vscode.commands.registerCommand('giskard-assistant.clearEnabledModels', async () => {
            store.setEnabledModels([]);
            localModelsTree.refresh();
            modelSettingsProvider.refresh();
            await provider.refreshState();
            EventBus.instance.fire('modelsUpdated');
            vscode.window.showInformationMessage(
                '🧹 Lista de modelos habilitados vaciada — escoge de nuevo en el árbol.'
            );
        }),
        // Wave 019: desbloqueo explícito de los modelos marcados como no
        // disponibles (404 de cuenta). Tras renovar la API key o si el
        // proveedor reactiva el modelo, el usuario los re-selecciona aquí y
        // luego los habilita desde el árbol.
        vscode.commands.registerCommand('giskard-assistant.clearUnavailableModels', async () => {
            // Wave 126: el actualizar ACTUALIZA — dispara re-probe de NIM en
            // el backend y limpia el caché del picker para re-frescar vivo.
            void fetch(`${getConnectorUrl()}/nim/refresh`, {
                method: 'POST',
                headers: { 'X-Client-Id': getClientId() }
            }).catch(() => {});
            clearNvidiaModelCache();
            const blocked = store.getUnavailableModels();
            if (blocked.length === 0) {
                vscode.window.showInformationMessage('✓ No hay modelos bloqueados.');
                return;
            }
            const picks = await vscode.window.showQuickPick(
                blocked.map((e) => ({
                    label: e.model,
                    description: e.reason,
                    detail: e.at ? `Bloqueado: ${new Date(e.at).toLocaleString()}` : undefined,
                    model: e.model
                })),
                {
                    canPickMany: true,
                    placeHolder: 'Modelos bloqueados por 404 de cuenta — elige cuáles reactivar',
                    title: 'Giskard: Reactivar modelos no disponibles'
                }
            );
            if (!picks || picks.length === 0) return;
            for (const pick of picks) {
                await store.clearUnavailableModel(pick.model);
            }
            localModelsTree.refresh();
            modelSettingsProvider.refresh();
            await provider.refreshState();
            EventBus.instance.fire('modelsUpdated');
            vscode.window.showInformationMessage(
                `♻️ Reactivados ${picks.length} modelo(s). Vuelve a habilitarlos desde el árbol si quieres usarlos.`
            );
        }),
        vscode.commands.registerCommand('giskard-assistant.presetFreeModels', async () => {
            // Wave 020: preset de arranque con los :free del catálogo vivo.
            // No cambia el modelo activo ni habilita nada a escondidas: solo
            // lo que el operador elige en el multi-pick. Los bloqueados por
            // 404 (wave 019) se excluyen con aviso y jamás se re-habilitan aquí.
            const active = store.getActive();
            if (!active || active.tag !== OPENROUTER_PROVIDER_TAG) {
                vscode.window.showInformationMessage(
                    '🎁 Preset :free: activa primero una conexión OpenRouter.'
                );
                return;
            }
            const free = await fetchOpenRouterFreeModels(active.url);
            if (free.length === 0) {
                vscode.window.showInformationMessage(
                    '🎁 Preset :free: el catálogo activo no tiene modelos :free ahora mismo.'
                );
                return;
            }
            const blocked = new Set(store.getUnavailableModels().map((entry) => entry.model));
            const offered = free.filter((id) => !blocked.has(id));
            if (offered.length === 0) {
                vscode.window.showInformationMessage(
                    `🎁 Preset :free: los ${free.length} gratis del catálogo están bloqueados (404) — ` +
                        'reactívalos explícitamente si el proveedor ya los resolvió.'
                );
                return;
            }
            const picks = await vscode.window.showQuickPick(
                offered.map((id) => ({ label: id, model: id })),
                {
                    canPickMany: true,
                    placeHolder:
                        'Modelos :free del catálogo vivo — elige qué habilitar (el modelo activo no cambia)',
                    title: 'Giskard: Preset modelos gratis (:free)'
                }
            );
            if (!picks || picks.length === 0) return;
            const plan = planFreePreset(
                picks.map((p) => p.model),
                { enabled: store.getEnabledModels(), blocked: [...blocked] }
            );
            let enabledCount = 0;
            for (const id of plan.toEnable) {
                if (await store.toggleModelEnabled(id)) enabledCount += 1;
            }
            localModelsTree.refresh();
            modelSettingsProvider.refresh();
            await provider.refreshState();
            EventBus.instance.fire('modelsUpdated');
            vscode.window.showInformationMessage(
                `🎁 Preset aplicado: ${enabledCount} habilitado(s), ` +
                    `${plan.alreadyEnabled.length} ya lo estaban, ` +
                    `${plan.blockedExcluded.length} bloqueado(s) excluido(s).`
            );
        }),
        vscode.commands.registerCommand('giskard-assistant.openSettingsModal', async () => {
            await vscode.commands.executeCommand('workbench.view.extension.giskard-explorer');
        }),
        vscode.commands.registerCommand('giskard-assistant.refreshTree', () => {
            localModelsTree.refresh();
            remoteConnsTree.refresh();
            EventBus.instance.fire('modelsUpdated');
            vscode.window.showInformationMessage('🔄 Árboles de Servidores y Modelos actualizados.');
        })
    ];
}
