/**
 * Giskard Assistant VSCode Extension — Adapter: Comando de Diagnósticos
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 036: canal "Giskard Diagnostics" — snapshot de configuración
 * efectiva + últimos eventos del streaming (TTFB, finish, errores).
 * Todo local y opt-in: si el setting diagnostics está en false, el canal
 * lo dice y no hay nada registrado.
 */

import * as vscode from 'vscode';
import { formatDiagnostics, setDiagnosticsEnabled } from '../core/chatDiagnostics';
import { appendAppLog, setAppLogSink } from '../core/appLog';

export function registerDiagnosticsCommands(context: vscode.ExtensionContext): vscode.Disposable[] {
    // Wave 044: canal de auditoría persistente de la sesión (alto nivel).
    const audit = vscode.window.createOutputChannel('Giskard Assistant');
    setAppLogSink((line) => audit.appendLine(line));
    appendAppLog('sesión iniciada — canal de auditoría listo');
    context.subscriptions.push(audit, {
        dispose: () => setAppLogSink(null)
    });

    const channel = vscode.window.createOutputChannel('Giskard Diagnostics');
    context.subscriptions.push(channel);

    return [
        vscode.commands.registerCommand('giskard-assistant.showDiagnostics', () => {
            const config = vscode.workspace.getConfiguration('giskard-assistant');
            const on = config.get<boolean>('diagnostics', false);
            setDiagnosticsEnabled(on);

            channel.clear();
            channel.appendLine('🔍 Giskard Diagnostics — snapshot de configuración efectiva\n');
            channel.appendLine(`diagnostics: ${on}`);
            channel.appendLine(
                `maxToolRounds: ${config.get<number>('maxToolRounds', 24)} (fusible de rondas)`
            );
            channel.appendLine(
                `maxToolContextTokens: ${config.get<number>('maxToolContextTokens', 0)} (0 = auto)`
            );
            channel.appendLine(`toolPermissions: ${config.get<string>('toolPermissions', 'ask')}`);
            channel.appendLine(`workspaceSandbox: ${config.get<boolean>('workspaceSandbox', true)}`);
            channel.appendLine('');
            channel.appendLine('── últimos eventos del streaming ──');
            channel.appendLine(formatDiagnostics(60));
            channel.show(true);
        })
    ];
}
