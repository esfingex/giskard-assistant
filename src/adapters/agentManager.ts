/**
 * Giskard Assistant VSCode Extension — Adapter: Agent Manager (TreeView + Runner)
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Orquestación multi-agente estilo Antigravity: cada run es un agente con su
 * propia tarea, modelo y salida (OutputChannel). Los runs remotos corren en
 * paralelo en background; los locales son single-thread (límite de wave 1).
 */

import * as vscode from 'vscode';
import { ConnectionStore } from '../core/connectionStore';
import { AGENT_RUNS_KEY } from '../core/constants';
import {
    AGENT_OUTPUT_CAP,
    AGENT_ROLES,
    AgentRun,
    AgentRunState,
    getRun,
    listRuns,
    updateRun
} from '../core/agentRegistry';
import { resolvePromptTarget } from './promptBuilder';
import { buildChatRequestBody, parseChatSseData, resolveChatEndpoint } from '../core/chatTransport';
import { runAgentLoopCore, toolTargetOf } from '../core/agentLoopCore';
import { executeReadOnlyTool } from './toolHandlers';
import { clampToolRounds, DEFAULT_MAX_TOOL_ROUNDS } from '../core/toolBudget';
import { calculateLoopBudget } from '../core/agentBudget';
import { streamOutputBudget, getModelMaxContextWindow, type ChatMessage } from '../core/contextWindow';

/** Bolsa de estado persistente de runs sobre globalState */
export function makeAgentRunState(context: vscode.ExtensionContext): AgentRunState {
    return {
        get: () => context.globalState.get<AgentRun[]>(AGENT_RUNS_KEY, []),
        set: (runs) => context.globalState.update(AGENT_RUNS_KEY, runs)
    };
}

const STATUS_ICON: Record<AgentRun['status'], string> = {
    queued: 'clock',
    running: 'sync~spin',
    done: 'check',
    error: 'error',
    cancelled: 'circle-slash'
};

const STATUS_LABEL: Record<AgentRun['status'], string> = {
    queued: '⏳ en cola',
    running: '🔄 ejecutando',
    done: '✅ completado',
    error: '❌ error',
    cancelled: '⛔ cancelado'
};

export class AgentRunTreeItem extends vscode.TreeItem {
    constructor(readonly run: AgentRun) {
        super(run.name, vscode.TreeItemCollapsibleState.None);
        const roleEmoji = AGENT_ROLES[run.role]?.emoji || '🛠️';
        this.description = `${roleEmoji} ${run.model} · ${STATUS_LABEL[run.status]}`;
        this.tooltip = new vscode.MarkdownString(
            `**${run.name}**\n\n- Estado: ${STATUS_LABEL[run.status]}\n- Modelo: ${run.model}\n- Tarea: ${run.task}` +
                (run.error ? `\n\n⚠️ ${run.error}` : '')
        );
        this.iconPath = new vscode.ThemeIcon(STATUS_ICON[run.status]);
        this.contextValue = run.status === 'done' ? 'agentRunDone' : 'agentRun';
        this.command = {
            command: 'giskard-assistant.openAgentRunOutput',
            title: 'Ver salida',
            arguments: [this]
        };
    }
}

export class GiskardAgentManagerTreeProvider implements vscode.TreeDataProvider<AgentRunTreeItem> {
    private _emitter = new vscode.EventEmitter<void>();
    readonly onDidChangeTreeData = this._emitter.event;

    constructor(private readonly context: vscode.ExtensionContext) {}

    refresh(): void {
        this._emitter.fire();
    }

    getTreeItem(item: AgentRunTreeItem): vscode.TreeItem {
        return item;
    }

    getChildren(): AgentRunTreeItem[] {
        const state = makeAgentRunState(this.context);
        return listRuns(state).map((r) => new AgentRunTreeItem(r));
    }

    getRunById(id: string): AgentRun | null {
        return getRun(makeAgentRunState(this.context), id);
    }
}

/** Ejecutor de runs: bucle agéntico read-only en background hacia un OutputChannel. */
/**
 * Protocolo de tools del bucle de Agent Manager: mismas formas que el
 * harness del chat ([TOOL_CALL]{...json...}[/END_TOOL]), SOLO lectura.
 * Los cambios al workspace salen como bloques de código con la ruta en el
 * comentario de la primera línea — nunca tools de escritura.
 */
const AGENT_LOOP_TOOL_PROTOCOL = `

Tienes herramientas de LECTURA del workspace abierto. Para pedir una, emite
exactamente (sin texto alrededor en la misma línea):
[TOOL_CALL]{"tool":"read_file","args":{"path":"src/main.ts"}}[/END_TOOL]
Herramientas disponibles (todas read-only — estos runs corren en background
sin supervisión: no se aplican ediciones ni comandos):
- read_file: {"path"} o {"path","start_line","end_line"} — ruta relativa a la raíz.
  Si el resultado trae [truncated: next_start=N], pedí el rango siguiente.
- list_dir: {"path"} — lista un directorio.
- search: {"query"} — texto a buscar en el proyecto.
- glob: {"pattern"} — patrón de archivos (ej. "src/**/*.ts").
Reglas: rutas relativas al workspace; pide todas las que necesites antes de
responder; NO uses rutas absolutas ni herramientas de escritura/exec/edit
(no existen aquí). Cuando tengas suficiente contexto, responde completo sin
tool calls. Si propones cambios de código, entrega el bloque con la ruta
del archivo como primera línea de comentario.`;

export class AgentRunner {
    private _aborts = new Map<string, AbortController>();

    constructor(
        private readonly store: ConnectionStore,
        private readonly context: vscode.ExtensionContext,
        private readonly refresh: () => void
    ) {}

    isRunning(id: string): boolean {
        return this._aborts.has(id);
    }

    cancel(id: string): void {
        this._aborts.get(id)?.abort();
    }

    async start(run: AgentRun): Promise<void> {
        const state = makeAgentRunState(this.context);
        const finish = (patch: Partial<AgentRun>) => {
            updateRun(state, run.id, { endedAt: new Date().toISOString(), ...patch });
            this.refresh();
        };

        const target = await resolvePromptTarget(this.store, run.model, undefined);
        if (!target.isRemoteConnection || !target.resolvedRemoteUrl) {
            finish({
                status: 'error',
                error: 'El bucle agéntico del Agent Manager corre con tools read-only del workspace sobre una conexión REMOTA (los locales siguen siendo single-thread). Activa una conexión remota y elige uno de sus modelos.'
            });
            return;
        }

        const channel = vscode.window.createOutputChannel(`Giskard Agent · ${run.name}`);
        channel.show(true);
        channel.appendLine(`▶️ ${run.name} — modelo: ${run.model}`);
        channel.appendLine(`📌 Tarea: ${run.task}`);
        channel.appendLine('─'.repeat(60));
        finish({ status: 'running', endedAt: undefined });

        const ac = new AbortController();
        this._aborts.set(run.id, ac);
        const endpoint = resolveChatEndpoint(target.resolvedRemoteUrl, target.apiKey, target.targetTag);
        const overrides = this.store.getModelOverrides(run.model);

        // Fusible de rondas: el mismo setting del chat (wave 022/023). El
        // presupuesto real del bucle sigue siendo la ventana del modelo,
        // calculada por core/agentBudget.ts (wave 029, defaults manager).
        const config = vscode.workspace.getConfiguration('giskard-assistant');
        const maxSteps = clampToolRounds(config.get<number>('maxToolRounds', DEFAULT_MAX_TOOL_ROUNDS));
        const loopBudget = calculateLoopBudget(
            run.model,
            { numCtx: overrides.numCtx, numPredict: overrides.numPredict },
            4096
        ).inputBudget;
        // Wave 057: tope de lectura proporcional al presupuesto del run.
        const maxReadChars = Math.max(2000, Math.min(24000, Math.floor(loopBudget * 0.25 * 3.2)));
        channel.appendLine(
            `🧮 Bucle agéntico: ${maxSteps} rondas máx. · presupuesto ${loopBudget} tokens · tools read-only`
        );

        const requestOpts = {
            protocol: endpoint.protocol,
            model: run.model,
            stream: true as const,
            // Wave 032: salida escalada por ventana (no amputar reportes del
            // 550B al default 4096); override solo si pidió más.
            maxTokens: streamOutputBudget(
                Math.min(overrides.numCtx || getModelMaxContextWindow(run.model), 32768),
                overrides.numPredict
            ),
            temperature: overrides.temperature,
            topP: overrides.topP,
            thinking: overrides.think,
            thinkingBudget: overrides.thinkBudget,
            baseUrl: target.resolvedRemoteUrl,
            directOpenAi: endpoint.directOpenAi
        };
        const systemMsg =
            (AGENT_ROLES[run.role]?.prompt || AGENT_ROLES.ejecutor.prompt) + AGENT_LOOP_TOOL_PROTOCOL;

        const startedAt = Date.now();
        try {
            channel.appendLine(`🔄 Conectando a ${endpoint.url}…`);
            const result = await runAgentLoopCore(
                {
                    streamChat: (messages) =>
                        this.streamRemoteTurn(requestOpts, endpoint, messages, ac, channel),
                    execTool: (call) => executeReadOnlyTool(call, { maxChars: maxReadChars }),
                    sink: {
                        onStepStart: (step) => channel.appendLine(`\n--- 🔧 Paso ${step} del agente ---`),
                        onEmptyReply: (step) =>
                            channel.appendLine(
                                `⚠️ ${run.model} no devolvió contenido en el paso ${step} (stream vacío)`
                            ),
                        onBlockingTools: (actions) =>
                            channel.appendLine(
                                `[ℹ️] Herramientas de escritura no disponibles en Agent Manager: ${actions.join(
                                    ', '
                                )}. Los cambios quedan como bloques de código en la respuesta.`
                            ),
                        onToolStart: (call) => channel.appendLine(`🔧 ${call.action} ${toolTargetOf(call)}…`),
                        onToolResult: (call, res) =>
                            channel.appendLine(
                                `[🔧 ${res.ok ? 'OK' : 'ERROR'} ${call.action} ${toolTargetOf(call)}]`
                            ),
                        onBudgetExhausted: (steps) =>
                            channel.appendLine(
                                `🛑 Presupuesto de rondas del agente (${steps}) agotado — el modelo siguió pidiendo tools.`
                            )
                    }
                },
                {
                    initialMessages: [
                        { role: 'system', content: systemMsg },
                        { role: 'user', content: run.task }
                    ],
                    maxSteps,
                    budgetTokens: loopBudget,
                    signal: ac.signal
                }
            );

            if (result.reason === 'empty-reply') {
                channel.appendLine(`\n❌ Stream vacío dentro del bucle del agente`);
                finish({
                    status: 'error',
                    error: 'El modelo no devolvió ninguna respuesta en un paso del bucle (stream vacío). Reintenta o usa un modelo más grande.'
                });
                return;
            }
            if (result.reason === 'aborted') {
                channel.appendLine(`\n⛔ Cancelado por el usuario`);
                finish({ status: 'cancelled' });
                return;
            }

            const totalS = Math.round((Date.now() - startedAt) / 1000);
            channel.appendLine(
                `\n${'─'.repeat(60)}\n✅ Completado en ${totalS}s — pasos ${result.stepsExecuted}, tools ${result.toolRuns.length}, respuesta ${result.finalReply.length} chars`
            );
            // Salida guardada (recortada) para encadenar el siguiente paso del ciclo
            finish({ status: 'done', output: (result.finalReply || '').slice(0, AGENT_OUTPUT_CAP) });
        } catch (err: any) {
            if (ac.signal.aborted) {
                channel.appendLine(`\n⛔ Cancelado por el usuario`);
                finish({ status: 'cancelled' });
            } else {
                channel.appendLine(`\n❌ ${err.message}`);
                finish({ status: 'error', error: err.message });
            }
        } finally {
            this._aborts.delete(run.id);
        }
    }

    /** Un turno de streaming SSE remoto del run: content y reasoning al canal, devuelve la respuesta. */
    private async streamRemoteTurn(
        requestOpts: {
            protocol: ReturnType<typeof resolveChatEndpoint>['protocol'];
            model: string;
            maxTokens: number;
            temperature?: number;
            topP?: number;
            thinking?: boolean;
            thinkingBudget?: number;
            baseUrl?: string;
            directOpenAi?: boolean;
        },
        endpoint: ReturnType<typeof resolveChatEndpoint>,
        messages: ChatMessage[],
        ac: AbortController,
        channel: vscode.OutputChannel
    ): Promise<string> {
        // NIM encola los modelos grandes (550b puede tardar minutos en dar el
        // primer token). Latido de espera + timeout de cola con error claro.
        const isLargeModel = /550b|405b|671b|235b|200b|ultra/i.test(requestOpts.model);
        const queueTimeoutMs = isLargeModel ? 600_000 : 180_000;
        const startedAt = Date.now();
        let firstTokenAt: number | null = null;
        let timedOut = false;
        const queueTimer = setTimeout(() => {
            if (!firstTokenAt) {
                timedOut = true;
                ac.abort();
            }
        }, queueTimeoutMs);
        const heartbeat = setInterval(() => {
            if (!firstTokenAt) {
                const s = Math.round((Date.now() - startedAt) / 1000);
                channel.appendLine(
                    `⏱ ${s}s sin primer token — el modelo puede estar en cola (NIM encola los grandes)`
                );
            }
        }, 30_000);

        try {
            const body = buildChatRequestBody({
                protocol: requestOpts.protocol,
                model: requestOpts.model,
                stream: true,
                messages,
                maxTokens: requestOpts.maxTokens,
                temperature: requestOpts.temperature,
                topP: requestOpts.topP,
                thinking: requestOpts.thinking,
                thinkingBudget: requestOpts.thinkingBudget,
                baseUrl: requestOpts.baseUrl,
                directOpenAi: requestOpts.directOpenAi
            });
            const res = await fetch(endpoint.url, {
                method: 'POST',
                headers: endpoint.headers,
                body: JSON.stringify(body),
                signal: ac.signal
            });
            if (!res.ok || !res.body) {
                const errText = await res.text().catch(() => res.statusText);
                throw new Error(`HTTP ${res.status}: ${errText.slice(0, 300)}`);
            }

            const reader = res.body.getReader();
            const decoder = new TextDecoder('utf-8');
            let buffer = '';
            let acc = '';
            let reasoningAcc = '';
            let inReasoning = false;
            let streamDone = false;
            // Wave 032: finish_reason del proveedor (corte por tope de salida).
            let lastFinish: string | undefined;

            const handleLine = (line: string): void => {
                if (!line.startsWith('data:')) return;
                const data = line.slice(5).trim();
                if (!data) return;
                const delta = parseChatSseData(requestOpts.protocol, data);
                if (delta.error) throw new Error(delta.error);
                if (delta.done) {
                    streamDone = true;
                    return;
                }
                if (delta.finish) {
                    lastFinish = delta.finish;
                    return;
                }

                const reasonTok = delta.reasoning || '';
                if (reasonTok) {
                    if (!firstTokenAt) {
                        firstTokenAt = Date.now();
                        channel.appendLine(
                            `🧠 Primer token en ${Math.round((firstTokenAt - startedAt) / 1000)}s — razonando…`
                        );
                    }
                    if (!inReasoning) {
                        inReasoning = true;
                        channel.appendLine('🧠 ── Razonamiento ──');
                    }
                    reasoningAcc += reasonTok;
                    channel.append(reasonTok);
                }

                const tok = delta.content || '';
                if (tok) {
                    if (!firstTokenAt) {
                        firstTokenAt = Date.now();
                        channel.appendLine(
                            `🧠 Primer token en ${Math.round((firstTokenAt - startedAt) / 1000)}s`
                        );
                    }
                    if (inReasoning) {
                        inReasoning = false;
                        channel.appendLine(
                            `\n── fin razonamiento (${reasoningAcc.length} chars) ──\n💬 Respuesta:`
                        );
                    }
                    acc += tok;
                    channel.append(tok);
                }
            };

            try {
                while (!streamDone) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    buffer += decoder.decode(value, { stream: true });
                    const lines = buffer.split('\n');
                    buffer = lines.pop() || '';
                    for (const line of lines) {
                        handleLine(line);
                        if (streamDone) break;
                    }
                }
                // El último chunk puede no terminar en '\n': procesarlo antes de
                // dar el stream por cerrado.
                if (buffer.trim() && !streamDone) handleLine(buffer);
            } finally {
                if (!streamDone) {
                    try {
                        await reader.cancel();
                    } catch {
                        /* ya cerrado */
                    }
                }
            }

            // Paridad con la versión pre-bucle: un modelo que solo razona y no
            // emite content no mata el run — la salida es el razonamiento.
            if (!acc.trim() && !reasoningAcc.trim()) return '';
            if (lastFinish === 'length' || lastFinish === 'max_tokens') {
                channel.appendLine(
                    `⛔ El proveedor cortó al tope de salida (finish_reason: ${lastFinish}, presupuesto ${requestOpts.maxTokens} tokens) — el run continuará si usas "chainAgentRun".`
                );
            }
            return acc.trim() ? acc : reasoningAcc;
        } catch (err: any) {
            if (timedOut) {
                const waitMin = Math.round(queueTimeoutMs / 60000);
                channel.appendLine(`\n⏱ Sin primer token tras ${waitMin} min — probablemente en cola de NIM`);
                throw new Error(
                    `Sin primer token tras ${waitMin} min (cola de NIM para modelos grandes). Reintenta o usa un modelo más chico.`,
                    { cause: err }
                );
            }
            if (ac.signal.aborted) {
                const cancelled = new Error('Cancelado por el usuario', { cause: err });
                cancelled.name = 'AbortError';
                throw cancelled;
            }
            throw new Error((err?.message || String(err)) as string, { cause: err });
        } finally {
            clearInterval(heartbeat);
            clearTimeout(queueTimer);
        }
    }
}
