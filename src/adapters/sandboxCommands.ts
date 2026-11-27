/**
 * Giskard Assistant VSCode Extension — Adapter: Sandbox Commands
 * Copyright (C) 2025  Giskard Project — GPL-3.0
 */

import * as vscode from 'vscode';
import { fetchSandboxList, fetchSandboxRead } from '../core/api';
import { errMsg } from '../core/errMsg';

interface SandboxEntry {
    is_dir?: boolean;
    name: string;
}

export function registerSandboxCommands(context: vscode.ExtensionContext) {
    const listCmd = vscode.commands.registerCommand('giskard-assistant.listSandbox', async () => {
        try {
            const data = await fetchSandboxList<SandboxEntry>('.');
            if (data.success && Array.isArray(data.data)) {
                const files = data.data
                    .map((f: { is_dir?: unknown; name?: string }) => `${f.is_dir ? '📁' : '📄'} ${f.name}`)
                    .join('\n');
                vscode.window.showInformationMessage(`Archivos del Sandbox:\n${files}`);
            } else {
                vscode.window.showErrorMessage(`Error: ${data.error}`);
            }
        } catch (err: unknown) {
            vscode.window.showErrorMessage(`Fallo al conectar: ${errMsg(err)}`);
        }
    });

    const readCmd = vscode.commands.registerCommand('giskard-assistant.readSandboxFile', async () => {
        const filePath = await vscode.window.showInputBox({ prompt: 'Ruta relativa en el sandbox:' });
        if (!filePath) return;

        try {
            const data = await fetchSandboxRead<string>(filePath);
            if (data.success) {
                const doc = await vscode.workspace.openTextDocument({ content: data.data });
                await vscode.window.showTextDocument(doc);
            } else {
                vscode.window.showErrorMessage(`Error al leer archivo: ${data.error}`);
            }
        } catch (err: unknown) {
            vscode.window.showErrorMessage(`Error de conexión: ${errMsg(err)}`);
        }
    });

    context.subscriptions.push(listCmd, readCmd);
}
