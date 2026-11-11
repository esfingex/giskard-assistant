/**
 * Eval harness — model call through the PRODUCT transport.
 *
 * Imports `out/core/chatTransport.js` (compiled from src/core/chatTransport.ts),
 * so endpoint resolution, request body, SSE parsing and finish_reason handling
 * are the same code the extension runs. The harness does not re-implement the
 * provider contract: if the transport is wrong, the eval must show it.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const transport = require('../../out/core/chatTransport.js');

export async function chat(messages, cfg) {
    const endpoint = transport.resolveChatEndpoint(
        cfg.baseUrl,
        cfg.apiKey || '',
        cfg.tag
    );
    const body = transport.buildChatRequestBody({
        protocol: endpoint.protocol,
        model: cfg.model,
        messages,
        stream: true,
        temperature: cfg.temperature ?? 0,
        maxTokens: cfg.maxTokens ?? 2048,
        directOpenAi: endpoint.directOpenAi,
        baseUrl: cfg.baseUrl
    });

    const started = Date.now();
    let res;
    try {
        res = await fetch(endpoint.url, {
            method: 'POST',
            headers: endpoint.headers,
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(cfg.timeoutMs ?? 180000)
        });
    } catch (err) {
        return { text: '', error: `fetch: ${err && err.message}`, ms: Date.now() - started };
    }

    if (!res.ok) {
        const preview = (await res.text().catch(() => '')).slice(0, 400);
        return { text: '', error: `HTTP ${res.status}: ${preview}`, ms: Date.now() - started };
    }

    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('text/event-stream')) {
        // Proveedor que ignora stream:true y responde JSON completo.
        const json = await res.json().catch(() => null);
        const parsed = json ? transport.parseChatCompletionResponse(endpoint.protocol, json) : null;
        return {
            text: parsed?.content || '',
            reasoning: parsed?.reasoning || '',
            finish: json?.choices?.[0]?.finish_reason,
            error: json?.error ? String(json.error.message || json.error) : undefined,
            ms: Date.now() - started
        };
    }

    let text = '';
    let reasoning = '';
    let finish;
    let error;
    let done = false;
    const decoder = new TextDecoder();
    let buffer = '';

    const reader = res.body.getReader();
    while (!done) {
        const { value, done: eof } = await reader.read();
        if (eof) break;
        buffer += decoder.decode(value, { stream: true });

        let cut;
        while ((cut = buffer.indexOf('\n\n')) !== -1) {
            const block = buffer.slice(0, cut);
            buffer = buffer.slice(cut + 2);
            const dataLines = block
                .split('\n')
                .filter((line) => line.startsWith('data:'))
                .map((line) => line.slice(5).trim());
            if (!dataLines.length) continue;
            const delta = transport.parseChatSseData(endpoint.protocol, dataLines.join('\n'));
            if (delta.error) {
                error = delta.error;
                done = true;
                break;
            }
            if (delta.content) text += delta.content;
            if (delta.reasoning) reasoning += delta.reasoning;
            if (delta.finish) finish = delta.finish;
            if (delta.done) {
                done = true;
                break;
            }
        }
    }

    return { text, reasoning, finish, error, ms: Date.now() - started };
}
