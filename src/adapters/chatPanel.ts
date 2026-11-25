/**
 * Giskard Assistant VSCode Extension — Adapter: Panel de chat
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 061: extraído de chatWebview.ts. Abre una pestaña de chat en un
 * WebviewPanel y la conecta al provider.
 */

import * as vscode from 'vscode';
import { ConnectionStore } from '../core/connectionStore';
import { GiskardChatWebviewProvider } from './chatWebview';

let _chatTabCounter = 1;

export function createNewChatPanelTab(
    context: vscode.ExtensionContext,
    store: ConnectionStore,
    title?: string
) {
    _chatTabCounter++;
    const panelTitle = title || `GISKARD #${_chatTabCounter}`;
    const panel = vscode.window.createWebviewPanel('giskard-chat-tab', panelTitle, vscode.ViewColumn.Beside, {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [context.extensionUri]
    });

    panel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'giskard.svg');

    const provider = new GiskardChatWebviewProvider(context.extensionUri, store);
    provider.attachPanel(panel);
}
