/**
 * Giskard Assistant VSCode Extension — Adapter: cierre de turno
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Waves 123/124: notificación de tarea larga (SO, >=45s) + acumulador de
 * tokens de sesión en la status bar. Célula propia para mantener
 * promptHandlers.ts bajo el gate de 500 líneas.
 */

import * as vscode from 'vscode';
import { addSessionTokens } from './statusBar';
import { estimateTokens } from '../core/contextWindow';

export function onTurnComplete(
    fullPrompt: string,
    answerText: string,
    targetModel: string,
    turnStart: number
): void {
    // Wave 124: acumular tokens estimados del turno (in+out)
    addSessionTokens(estimateTokens(fullPrompt) + estimateTokens(answerText));

    // Wave 123: tarea larga → notificación del SO (la ventana puede estar en
    // segundo plano mientras el agente trabaja).
    const turnSecs = Math.round((Date.now() - turnStart) / 1000);
    if (turnSecs >= 45) {
        void vscode.window
            .showInformationMessage(
                `✓ Giskard terminó la tarea en ${turnSecs}s (${targetModel})`,
                'Ir al chat'
            )
            .then((pick) => {
                if (pick) void vscode.commands.executeCommand('giskard.chatView.focus');
            });
    }
}
