/**
 * Giskard Assistant VSCode Extension — Adapter: Comandos de Chat (apertura, sync, código adjunto)
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Extraída de extension.ts. Comandos: revertLastAiChange, openChat,
 * openChatRight, openChatTab, syncState, attachCodeToChat.
 */

import * as vscode from 'vscode';
import { ConnectionStore } from '../core/connectionStore';
import { checkHealth, fetchWaveCurrent, fetchWorkspaceList } from '../core/api';
import { GiskardChatWebviewProvider } from './chatWebview';
import { createNewChatPanelTab } from './chatPanel';
import { revertLastAiEdit } from './diffHandlers';
import { delegateToOpenCode } from '../core/opencodeDelegation';

export interface ChatCommandsContext {
    context: vscode.ExtensionContext;
    store: ConnectionStore;
    provider: GiskardChatWebviewProvider;
}

export function registerChatCommands(ctx: ChatCommandsContext): vscode.Disposable[] {
    const { context, store, provider } = ctx;

    return [
        // Wave 040:(instrucciones personalizadas del asistente) — el archivo
        // .giskard/instructions.md es la "ventana" de configuración de
        // conducta/formato; se crea con plantilla si no existe y se abre.
        vscode.commands.registerCommand('giskard-assistant.editAssistantInstructions', async () => {
            const folders = vscode.workspace.workspaceFolders;
            if (!folders || folders.length === 0) {
                vscode.window.showWarningMessage(
                    'Abre un workspace para editar las instrucciones del asistente.'
                );
                return;
            }
            const fileUri = vscode.Uri.joinPath(folders[0].uri, '.giskard', 'instructions.md');
            try {
                await vscode.workspace.fs.stat(fileUri);
            } catch {
                const TEMPLATE = [
                    '# Instrucciones personalizadas del asistente',
                    '',
                    '> Wave 040 — este archivo se inyecta en el prompt de entrada del chat',
                    '> (junto a AGENTS.md/reglas del proyecto). Escribí aquí CÓMO querés',
                    '> que se comporte la IA: idioma, tono, formato, lengajes, qué evitar,',
                    '> reglas fijas del proyecto, etc.',
                    '',
                    '## Conducta',
                    '- Respondé en español rioplatense, técnico y conciso.',
                    '- Para análisis largos: tablas y secciones cortas, máximo 200 líneas.',
                    '',
                    '## Proyecto',
                    '- No modifiques archivos fuera de src/ y media/ sin pedirme.',
                    '- Antes de proponer un cambio, leé el archivo destino.'
                ].join('\n\n');
                await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(folders[0].uri, '.giskard'));
                await vscode.workspace.fs.writeFile(fileUri, Buffer.from(TEMPLATE, 'utf8'));
            }
            const doc = await vscode.workspace.openTextDocument(fileUri);
            await vscode.window.showTextDocument(doc, { preview: false });
        }),
        // Fase 3c: Revert last AI edit (one-click undo of applied changes)
        vscode.commands.registerCommand('giskard-assistant.revertLastAiChange', () => {
            if (!revertLastAiEdit()) {
                vscode.window.showInformationMessage('No hay cambios de IA recientes para revertir.');
            }
        }),
        vscode.commands.registerCommand('giskard-assistant.newChatContext', async () => {
            await vscode.commands.executeCommand('giskard.chatView.focus');
            provider.postMessage({ type: 'clearMessages' });
            vscode.window.showInformationMessage('💬✨ New chat context initialized.');
        }),
        vscode.commands.registerCommand('giskard-assistant.openChat', async () => {
            await vscode.commands.executeCommand('giskard.chatView.focus');
            await vscode.commands
                .executeCommand('workbench.action.focusSecondarySideBar')
                .then(undefined, () => {});
        }),
        vscode.commands.registerCommand('giskard-assistant.openChatRight', async () => {
            await vscode.commands.executeCommand('giskard.chatView.focus');
            await vscode.commands
                .executeCommand('workbench.action.focusSecondarySideBar')
                .then(undefined, () => {});
        }),
        vscode.commands.registerCommand('giskard-assistant.openChatTab', () => {
            createNewChatPanelTab(context, store);
        }),
        vscode.commands.registerCommand('giskard-assistant.syncState', async () => {
            await provider.refreshState();
            vscode.window.showInformationMessage('✓ Estado del conector sincronizado.');
        }),
        // Ctrl+L — Adjuntar código seleccionado al chat
        vscode.commands.registerCommand('giskard-assistant.attachCodeToChat', async () => {
            const editor = vscode.window.activeTextEditor;
            if (!editor) {
                vscode.window.showWarningMessage('Giskard: Abre un archivo de código para adjuntar al chat.');
                return;
            }

            const selection = editor.selection;
            const document = editor.document;

            // Capture selected text or full cursor block (current line if no selection)
            const selectedText = document.getText(
                selection.isEmpty ? document.lineAt(selection.active.line).range : selection
            );

            const relativePath = vscode.workspace.asRelativePath(document.uri);
            const startLine = (selection.isEmpty ? selection.active.line : selection.start.line) + 1;
            const endLine = (selection.isEmpty ? selection.active.line : selection.end.line) + 1;
            const lang = document.languageId;

            const contextBlock = {
                relativePath,
                startLine,
                endLine,
                code: selectedText,
                lang
            };

            // Open / focus the Giskard chat panel
            await vscode.commands.executeCommand('workbench.view.extension.giskard-sidebar');

            // Inject snippet into Webview with pre-fill prompt
            provider.injectCodeContext(contextBlock);
        }),
        // Wave 056 — delegar una tarea de solo lectura a OpenCode local (free)
        vscode.commands.registerCommand('giskard-assistant.delegateToOpenCode', async () => {
            const cfg = vscode.workspace.getConfiguration('giskard-assistant');
            if (!vscode.workspace.isTrusted) {
                vscode.window.showWarningMessage(
                    'Giskard: la delegación a OpenCode está deshabilitada en workspaces no confiables.'
                );
                return;
            }
            if (!cfg.get<boolean>('opencodeDelegation.enabled', false)) {
                const pick = await vscode.window.showWarningMessage(
                    'La delegación a OpenCode está deshabilitada.',
                    'Abrir Settings'
                );
                if (pick) {
                    await vscode.commands.executeCommand(
                        'workbench.action.openSettings',
                        'giskard-assistant.opencodeDelegation'
                    );
                }
                return;
            }
            const folders = vscode.workspace.workspaceFolders;
            if (!folders || folders.length === 0) {
                vscode.window.showWarningMessage('Giskard: abrí un workspace para delegar.');
                return;
            }
            const prompt = await vscode.window.showInputBox({
                prompt: 'Tarea para el subagente OpenCode (solo lectura)',
                placeHolder: 'Ej.: revisá cómo se autentica el chat y citá archivos/líneas',
                ignoreFocusOut: true
            });
            if (!prompt || !prompt.trim()) return;

            const model = cfg.get<string>('opencodeDelegation.model', '') || undefined;
            const seconds = Math.max(
                15,
                Math.min(900, cfg.get<number>('opencodeDelegation.timeoutSeconds', 180))
            );
            const result = await vscode.window.withProgress(
                {
                    location: vscode.ProgressLocation.Notification,
                    title: 'OpenCode: delegando tarea (solo lectura)…',
                    cancellable: false
                },
                () =>
                    delegateToOpenCode({
                        prompt: prompt.trim(),
                        directory: folders[0].uri.fsPath,
                        model,
                        timeoutMs: seconds * 1000
                    })
            );
            if (!result.ok) {
                vscode.window.showErrorMessage(`OpenCode: ${result.error}`);
                return;
            }
            const doc = await vscode.workspace.openTextDocument({
                language: 'markdown',
                content: `# OpenCode · ${result.model || 'default'}\n\n${result.text}\n`
            });
            await vscode.window.showTextDocument(doc, { preview: false });
        })
    ];
}

/** Verificación pasiva al activar (sin acciones automáticas). Extraída de extension.ts. */
export async function passiveStartupCheck(): Promise<void> {
    const isOnline = await checkHealth();
    if (isOnline) {
        const folders = vscode.workspace.workspaceFolders;
        if (folders && folders.length > 0) {
            await fetchWorkspaceList();
            await fetchWaveCurrent(folders[0].uri.fsPath);
        }
        // Health OK — extension is ready, no auto-chat actions
    }
    // If offline: silently wait for user to interact
}
