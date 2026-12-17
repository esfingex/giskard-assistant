/**
 * Giskard Assistant VSCode Extension — Adapter: Inline Code Completions (FIM / Ghost Text)
 * Copyright (C) 2025-2026 Giskard Project
 */

import * as vscode from 'vscode';
import { ConnectionStore } from '../core/connectionStore';
import { fetchWithTimeout, getClientToken } from '../core/api';
import { isSensitivePath } from '../core/security';
import {
    buildChatRequestBody,
    parseChatCompletionResponse,
    parseChatSseData,
    resolveChatEndpoint
} from '../core/chatTransport';

/** Default inline completion model — override via giskard-assistant.inlineCompletionModel setting */
const DEFAULT_INLINE_MODEL = 'qwen2.5-coder:1.5b';

const INLINE_TIMEOUT_MS = 2500;
const MAX_INLINE_TOKENS = 48;

export class GiskardInlineCompletionProvider implements vscode.InlineCompletionItemProvider {
    constructor(private readonly store: ConnectionStore) {}

    async provideInlineCompletionItems(
        document: vscode.TextDocument,
        position: vscode.Position,
        context: vscode.InlineCompletionContext,
        token: vscode.CancellationToken
    ): Promise<vscode.InlineCompletionItem[] | vscode.InlineCompletionList | null> {
        if (token.isCancellationRequested || position.line < 0) return null;

        const prefix = document.getText(
            new vscode.Range(new vscode.Position(Math.max(0, position.line - 15), 0), position)
        );
        if (!prefix.trim()) return null;
        // No mandar fragmentos de credenciales a ningún proveedor (local o remoto).
        if (
            isSensitivePath(vscode.workspace.asRelativePath(document.uri, false)) ||
            isSensitivePath(document.uri.fsPath)
        ) {
            return null;
        }

        try {
            const config = vscode.workspace.getConfiguration('giskard-assistant');
            const configuredModel = config.get<string>('inlineCompletionModel', '');
            const model = configuredModel || DEFAULT_INLINE_MODEL;
            const prompt = `Complete code inline:\n${prefix}`;

            // Preferir una conexión Ollama activa: el inline completion es
            // local y no debe depender de backend local ni de un proveedor remoto.
            const connections = this.store.getAll();
            const ollamaConn = connections.find((c) => c.isActive && c.tag === 'ollama');
            const activeConn = ollamaConn || this.store.getActive() || this.store.getActiveLocal();
            if (!activeConn) return null;

            const baseUrl = activeConn.url.replace(/\/$/, '');
            const isOllama = activeConn.tag === 'ollama' || /:11434(?:\/|$)/.test(baseUrl);
            const isGiskardSys = activeConn.tag === 'giskard-sys' || /:3500(?:\/|$)/.test(baseUrl);
            const allowRemote = config.get<boolean>('inlineCompletionAllowRemote', false);
            // Remoto = opt-in explícito; en workspace no confiable, solo local.
            if (!isOllama && !isGiskardSys && !allowRemote) return null;
            if (!vscode.workspace.isTrusted && !isOllama) return null;

            let text = '';
            if (isOllama) {
                text = await this._ollamaCompletion(baseUrl, model, prompt, token);
            } else if (isGiskardSys) {
                text = await this._giskardCompletion(baseUrl, model, prompt, token);
            } else {
                text = await this._remoteCompletion(baseUrl, activeConn.tag, model, prompt, token);
            }

            if (token.isCancellationRequested) return null;
            if (text && text.trim()) {
                const cleanText = text.replace(/^```[a-z]*\n?/i, '').replace(/\n?```$/i, '');
                if (cleanText.trim()) {
                    return [new vscode.InlineCompletionItem(cleanText, new vscode.Range(position, position))];
                }
            }
        } catch {
            /* el inline completion es best-effort: nunca debe romper el editor */
        }

        return null;
    }

    /** Ollama /api/chat (no /chat/completions: esa ruta no existe en 11434). */
    private async _ollamaCompletion(
        ollamaUrl: string,
        model: string,
        prompt: string,
        token: vscode.CancellationToken
    ): Promise<string> {
        if (token.isCancellationRequested) return '';
        const res = await fetchWithTimeout(
            `${ollamaUrl}/api/chat`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    model,
                    messages: [{ role: 'user', content: prompt }],
                    stream: false,
                    options: { num_predict: MAX_INLINE_TOKENS, temperature: 0.2 }
                })
            },
            INLINE_TIMEOUT_MS
        ).catch(() => null);
        if (!res || !res.ok) return '';
        const data = (await res.json().catch(() => null)) as {
            message?: { content?: unknown };
            response?: unknown;
        } | null;
        return String(data?.message?.content || data?.response || '');
    }

    /** backend local no expone /v1/chat/completions: su stream real es /llm/stream. */
    private async _giskardCompletion(
        connectorUrl: string,
        model: string,
        prompt: string,
        token: vscode.CancellationToken
    ): Promise<string> {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), INLINE_TIMEOUT_MS);
        const cancelListener = token.onCancellationRequested(() => controller.abort());
        try {
            const headers: Record<string, string> = {
                'Content-Type': 'application/json',
                Accept: 'text/event-stream'
            };
            const clientToken = getClientToken();
            if (clientToken) headers['X-Client-Token'] = clientToken;

            const res = await fetch(`${connectorUrl}/llm/stream`, {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    prompt,
                    model,
                    session_id: 'inline-completion',
                    project: 'inline-completion'
                }),
                signal: controller.signal
            });
            if (!res.ok || !res.body) return '';

            const reader = res.body.getReader();
            const decoder = new TextDecoder('utf-8');
            let buffer = '';
            let text = '';
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop() || '';
                for (const line of lines) {
                    if (!line.startsWith('data:')) continue;
                    const delta = parseChatSseData('openai', line.slice(5).trim());
                    if (delta.content) text += delta.content;
                    if (delta.done) return text;
                }
                if (text.length > 1200) {
                    try {
                        await reader.cancel();
                    } catch {
                        /* best-effort */
                    }
                    return text;
                }
            }
            return text;
        } finally {
            clearTimeout(timer);
            cancelListener.dispose();
        }
    }

    /** OpenAI-compatible / Anthropic / Gemini mediante el transporte compartido. */
    private async _remoteCompletion(
        baseUrl: string,
        tag: string,
        model: string,
        prompt: string,
        token: vscode.CancellationToken
    ): Promise<string> {
        if (token.isCancellationRequested) return '';
        const connection = this.store.getConnectionByTag(tag);
        const apiKeyRes = connection?.id
            ? { apiKey: (await this.store.getApiKey(connection.id)) || '' }
            : await this.store.getAnyRemoteApiKey(tag);
        const apiKey = apiKeyRes?.apiKey || '';
        if (!apiKey) return '';

        const endpoint = resolveChatEndpoint(baseUrl, apiKey, tag);
        const body = buildChatRequestBody({
            protocol: endpoint.protocol,
            model,
            messages: [{ role: 'user', content: prompt }],
            stream: false,
            maxTokens: MAX_INLINE_TOKENS,
            temperature: 0.2,
            baseUrl,
            directOpenAi: endpoint.directOpenAi
        });
        const res = await fetchWithTimeout(
            endpoint.url,
            {
                method: 'POST',
                headers: endpoint.headers,
                body: JSON.stringify(body)
            },
            INLINE_TIMEOUT_MS
        ).catch(() => null);
        if (!res || !res.ok) return '';
        const data = (await res.json().catch(() => null)) as {
            message?: { content?: unknown };
            response?: unknown;
        } | null;
        return parseChatCompletionResponse(endpoint.protocol, data).content;
    }
}
