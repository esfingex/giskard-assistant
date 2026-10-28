/**
 * Giskard Assistant VSCode Extension — Thinking emitter
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Separa el razonamiento (reasoning_content / thinking) del texto visible y
 * lo emite envuelto en <think>…</think> para el bloque colapsable del webview.
 */

import type * as vscode from 'vscode';

/**
 * Wave 015: separa en origen el razonamiento (reasoning_content / thinking)
 * del texto visible. Los tokens de reasoning se emiten envueltos en
 * `<think>…</think>` y el webview los pinta en un bloque colapsable.
 * `answer` (solo respuesta) es lo que se persiste en historial y se usa para
 * diff/tool-calls — el modelo no debe re-leer su propio monólogo interno.
 */
export function createThinkingEmitter(view: vscode.WebviewView, model: string, tabId?: string) {
    let accumulated = '';
    let answer = '';
    let thinking = '';
    let thinkingOpen = false;

    const post = (text: string) => {
        view.webview.postMessage({ type: 'streamToken', token: text, model, tabId });
    };

    return {
        push(token: string, isReasoning: boolean): void {
            if (!token) return;
            if (isReasoning) {
                if (!thinkingOpen) {
                    thinkingOpen = true;
                    accumulated += '<think>\n';
                    post('<think>\n');
                }
                thinking += token;
                accumulated += token;
                post(token);
                return;
            }
            if (thinkingOpen) {
                thinkingOpen = false;
                accumulated += '\n</think>\n\n';
                post('\n</think>\n\n');
            }
            answer += token;
            accumulated += token;
            post(token);
        },
        /** Cierra el bloque si el stream terminó mientras el modelo razonaba. */
        finish(): { accumulated: string; answer: string; thinking: string } {
            if (thinkingOpen) {
                thinkingOpen = false;
                accumulated += '\n</think>\n';
                post('\n</think>\n');
            }
            return { accumulated, answer, thinking };
        },
        get text(): string {
            return accumulated;
        },
        get answerText(): string {
            return answer;
        }
    };
}

