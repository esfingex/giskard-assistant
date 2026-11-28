/**
 * Giskard Assistant VSCode Extension — Core: generador de mensajes de commit
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 121: lee el staged diff y genera el mensaje de commit con el modelo
 * activo (vía silentComplete — sin tocar el chat). El mensaje se deja en el
 * input box del SCM para que el operador lo apruebe/editando.
 *
 * El estilo lo aprende del ESTILO REAL del repo (ver git log): convencional,
 español, con el POR QUÉ, línea 1 ≤ 72 chars.
 */

import * as vscode from 'vscode';
import { silentComplete } from './silentComplete';
import type { ConnectionStore, Connection } from './connectionStore';
import type { ChatMessage } from './contextWindow';

const MAX_DIFF_CHARS = 12000;

/** Prompt generador: diff acotado + reglas de estilo del ecosistema giskard. */
export function buildCommitPrompt(diff: string, recentStyle: string): ChatMessage[] {
    const acotado =
        diff.length > MAX_DIFF_CHARS ? diff.slice(0, MAX_DIFF_CHARS) + '\n… [diff recortado]' : diff;
    return [
        {
            role: 'user',
            content:
                'Generá el mensaje de commit para este staged diff.\n\n' +
                'Reglas: convencional (feat|fix|refactor|docs|chore(scope): [etiqueta]), ' +
                'en español, línea 1 ≤ 72 chars con el POR QUÉ, cuerpo con detalles si hace falta. ' +
                'Solo el mensaje, sin comillas ni explicaciones extra.\n\n' +
                (recentStyle ? `Estilo de commits recientes de este repo:\n${recentStyle}\n\n` : '') +
                'STAGED DIFF:\n' +
                acotado
        }
    ];
}

/** Conexión preferida para llamadas silenciosas: local (ollama) → activa → primera. */
export function pickSilentConnection(store: ConnectionStore): Connection | null {
    return store.getActiveLocal() || store.getActive() || null;
}

/** Ejecuta el flujo completo y deja el mensaje en el input del SCM. */
export async function generateCommitMessage(
    store: ConnectionStore,
    cwd: string | undefined,
    deps: { runGitDiff?: () => Promise<string> } = {}
): Promise<string | null> {
    // 1. staged diff
    let diff = '';
    try {
        const { runLocalCommand } = await import('./localExec');
        const res = await runLocalCommand('git', ['diff', '--cached'], {
            cwd: cwd || process.cwd(),
            maxOutputBytes: 2_000_000
        });
        diff = res.output || '';
    } catch (err: unknown) {
        void err;
        if (deps.runGitDiff) diff = await deps.runGitDiff();
    }
    if (!diff.trim()) {
        vscode.window.showInformationMessage('No hay cambios staged para generar el mensaje de commit.');
        return null;
    }

    // 2. conexión + modelo
    const conn = pickSilentConnection(store);
    if (!conn) {
        vscode.window.showWarningMessage('No hay conexión de modelo activa para generar el commit.');
        return null;
    }
    const apiKey = conn.secretRef ? await store.getApiKey(conn.id) : undefined;
    const model = vscode.workspace.getConfiguration('giskard-assistant').get<string>('commitGen.model', '');
    if (!model) {
        vscode.window.showWarningMessage(
            'Configurá giskard-assistant.commitGen.model (ej: qwen3-coder:30b o el de tu conexión) para generar commits.'
        );
        return null;
    }

    // 3. estilo reciente: últimas 8 líneas-tema del log
    let style: string;
    try {
        const { runLocalCommand } = await import('./localExec');
        const log = await runLocalCommand('git', ['log', '--oneline', '-8'], { cwd: cwd || process.cwd() });
        style = log.output || '';
    } catch {
        style = '';
    }

    // 4. generar
    const generated = await silentComplete(
        buildCommitPrompt(diff, style),
        { baseUrl: conn.url, apiKey, tag: conn.tag },
        model
    );
    const message = generated.trim().replace(/^["']+|["']+$/g, '');
    if (!message) {
        vscode.window.showWarningMessage('El modelo no devolvió un mensaje de commit utilizable.');
        return null;
    }

    // 5. al input box del SCM (el operador lo aprueba editando si quiere)
    try {
        const git = vscode.extensions.getExtension('vscode.git')?.exports;
        const api = git?.getAPI?.(1);
        const repo = api?.repositories?.[0];
        if (repo) {
            repo.inputBox.value = message;
            vscode.window.showInformationMessage(
                `✓ Mensaje de commit generado (${message.length} chars) — revisalo en el input del SCM.`
            );
        } else {
            await vscode.env.clipboard.writeText(message);
            vscode.window.showInformationMessage('Sin repo Git activo: mensaje copiado al portapapeles.');
        }
    } catch {
        await vscode.env.clipboard.writeText(message);
        vscode.window.showInformationMessage('Mensaje copiado al portapapeles.');
    }
    return message;
}
