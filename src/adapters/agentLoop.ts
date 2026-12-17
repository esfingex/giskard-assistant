/**
 * Giskard Assistant VSCode Extension — Adapter: Agent Loop
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Extracted from chatWebview.ts (v4.3.0 decomposition, wave 3).
 * Host-side agent loop for local Ollama models: model → read-only tools → model,
 * with history + token budget, plus project rules/memory loading, auto-verify,
 * BCF memory compression and plan approval re-prompt.
 *
 * Functions are pure of `this` — they receive the context explicitly.
 */

import * as vscode from 'vscode';
import { GiskardResponse, fetchWithTimeout, getClientId, getConnectorUrl } from '../core/api';
import { buildChatMessages, trimHistory, ChatMessage } from '../core/contextWindow';
import { digestHistory } from '../core/compaction';
import { outputBudgetFor, stepsFor } from '../core/modelProfiles';
import { calculateLoopBudget } from '../core/agentBudget';
import { clampToolRounds, DEFAULT_MAX_TOOL_ROUNDS } from '../core/toolBudget';
import { runAgentLoopCore, toolTargetOf } from '../core/agentLoopCore';
import { runLocalCommand } from '../core/localExec';
import { executeReadOnlyTool } from './toolHandlers';
import { skillsIndexForChat } from '../core/workspaceSkills';
import { setAgentActivity, clearAgentActivity } from './statusBar';
import { errMsg } from '../core/errMsg';

/** Mutable model/context state shared between the chat adapter and the loop. */
export interface AgentState {
    lastModel: string;
    lastOllamaUrl: string;
    lastTabId?: string;
    lastBotResponse: string;
    /** Wave 038: clave de historial del último turno (para el fix de autoVerify). */
    lastHistoryKey?: string;
}

/** Explicit dependency bag passed by the chat adapter. */
export interface AgentLoopContext {
    view?: vscode.WebviewView;
    agentState: AgentState;
    tabHistory: Map<string, ChatMessage[]>;
    streamChat(messages: ChatMessage[], model: string, ollamaUrl: string, tabId?: string): Promise<string>;
    maybeAutoTriggerDiff(
        userPrompt: string,
        reply: string,
        extractedPath?: string,
        includeActiveFile?: boolean
    ): Promise<void>;
    handlePrompt(
        prompt: string,
        model?: string,
        includeFile?: boolean,
        mode?: string,
        tabId?: string
    ): Promise<void>;
    clearAbort(): void;
    /** Wave 062: controlador activo para que Stop corte también el loop local. */
    getAbort?(): AbortController | null;
    firstEnabledModel(): string;
    getOverrides?(model: string): { numCtx?: number; numPredict?: number } | undefined;
}

/**
 * Fusible de rondas del loop local (wave 054): el MISMO setting que usan el
 * webview y el Agent Manager. Antes había un `MAX_AGENT_STEPS = 6` que
 * ignoraba `maxToolRounds` (default 24) y cortaba la exploración local.
 */
function resolveMaxAgentSteps(): number {
    return clampToolRounds(
        vscode.workspace
            .getConfiguration('giskard-assistant')
            .get<number>('maxToolRounds', DEFAULT_MAX_TOOL_ROUNDS)
    );
}

/** Wave 056: protocolo opcional para el loop local (solo si está habilitado). */
const OPENCODE_DELEGATION_PROTOCOL = `
[DELEGACIÓN A OPENCODE]
Para investigación acotada o explorar otro proyecto, podés delegar a un
subagente local de SOLO LECTURA (modelo free de OpenCode):
[TOOL_CALL]{"tool":"opencode_delegate","args":{"prompt":"<tarea concreta>"}}[/END_TOOL]
Corre en el workspace actual; no edita archivos ni ejecuta shell. Usalo para
leer/buscar y sintetizar, nunca para escribir. El resultado vuelve como tool.`;

function opencodeDelegationEnabled(): boolean {
    return vscode.workspace
        .getConfiguration('giskard-assistant')
        .get<boolean>('opencodeDelegation.enabled', false);
}

// ── Límite de auto-correcciones (Req 3, wave 012) ─────────────────────────────
let _verifyIterations = 0;

export function resetVerifyIterations(): void {
    _verifyIterations = 0;
}

// Wave 061: reglas/memoria viven en agentLoopProject.ts (re-export para call sites).
export { loadProjectRules, fetchProjectMemory } from './agentLoopProject';

/** Fase 2: host-side agent loop for local Ollama models — model → read-only tools → model, with history + budget
 *
 * Wave 025: el bucle vivo vive en core/agentLoopCore.ts; este adapter solo
 * traduce los sinks del núcleo a postMessages del webview, byte-identicos a
 * la versión pre-extracción (wave 13/023).
 */
export async function agentLoopOllama(
    ctx: AgentLoopContext,
    system: string,
    userContent: string,
    model: string,
    ollamaUrl: string,
    userPrompt: string,
    extractedPath?: string,
    includeActiveFile?: boolean,
    tabId?: string,
    historyKey?: string
): Promise<void> {
    const view = ctx.view;
    if (!view) return;
    // Wave 054: leer el fusible configurado una vez por turno.
    // Wave 131: los reasoners necesitan el doble de rondas (piensan entre rondas)
    const maxSteps = stepsFor(model, resolveMaxAgentSteps());
    ctx.agentState.lastModel = model;
    ctx.agentState.lastOllamaUrl = ollamaUrl;
    // Wave 038: la clave del hilo la decide el host (conoce el proveedor
    // exacto); con Continuity=OFF es la pestaña pura (byte-idéntico).
    const key = historyKey || tabId || '_main';
    let history = ctx.tabHistory.get(key) || [];
    // Presupuesto dinámico unificado (wave 029): core/agentBudget.ts.
    const overrides = ctx.getOverrides?.(model);
    // Wave 131: salida x4 para reasoners (el thinking consume el presupuesto)
    const loopBudget = calculateLoopBudget(
        model,
        { numCtx: overrides?.numCtx, numPredict: overrides?.numPredict ?? outputBudgetFor(model, undefined) },
        8192
    ).inputBudget;
    // Wave 116: compactación mecánica — digiere turnos viejos (hilo preservado)
    // antes del recorte duro de buildChatMessages/trimHistory.
    history = digestHistory(history, Math.floor(loopBudget * 0.55));
    // Wave 057: una lectura no debe comerse más de ~25% del presupuesto.
    const maxReadChars = Math.max(2000, Math.min(24000, Math.floor(loopBudget * 0.25 * 3.2)));

    try {
        // Wave 056: el protocolo de delegación solo existe en el loop local y
        // solo si el operador lo habilitó; el webview remoto no lo ve.
        // Wave 109: índice de skills del workspace (gaoyuan.skills-vscode y
        // otros gestores) — cacheado, '' si no hay skills o setting apagado.
        const skillsBlock = await skillsIndexForChat();
        // Wave 132: protocolo JSON forzado — Ollama pide format:json y el
        // modelo responde SÓLO el objeto (determinismo por gramática).
        const JSON_PROTOCOL = [
            '[PROTOCOLO DE RESPUESTA — OBLIGATORIO]',
            'Respondé ÚNICAMENTE un objeto JSON válido, sin texto fuera de él:',
            '{"thought": "<razonamiento breve>", "tool": "<nombre>|null", "args": {…}|null, "reply": "<texto final cuando no haya más tools>"}',
            'Ejemplo con tool: {"thought": "leo el plan", "tool": "read_file", "args": {"path": "plan.md"}}',
            'Ejemplo final: {"thought": "listo", "tool": null, "args": null, "reply": "Resumen de lo hecho…"}'
        ].join('\n');
        const systemWithDelegation = [
            system,
            skillsBlock,
            JSON_PROTOCOL,
            opencodeDelegationEnabled() ? OPENCODE_DELEGATION_PROTOCOL : null
        ]
            .filter(Boolean)
            .join('\n\n');
        const result = await runAgentLoopCore(
            {
                streamChat: (messages) => ctx.streamChat(messages, model, ollamaUrl, tabId),
                execTool: (call) => executeReadOnlyTool(call, { maxChars: maxReadChars }),
                sink: {
                    onStepStart: (step) =>
                        view.webview.postMessage({
                            type: 'streamToken',
                            token: `\n\n--- 🔧 Paso ${step} del agente ---\n`,
                            model,
                            tabId
                        }),
                    onEmptyReply: (step) =>
                        view.webview.postMessage({
                            type: 'streamError',
                            model,
                            tabId,
                            error:
                                `⚠️ ${model} no devolvió contenido en el paso ${step} del agente.\n\n` +
                                `💡 Causas típicas: ventana de contexto agotada por el contenido de las tools o proveedor saturado. Reintenta o usa un modelo más grande.`
                        }),
                    onBlockingTools: (actions) =>
                        view.webview.postMessage({
                            type: 'streamToken',
                            token: `\n\n[ℹ️] El modelo pidió ${actions.join(', ')} — aplícalo con el botón 📝 Apply Change.\n`,
                            model,
                            tabId
                        }),
                    onToolStart: (call) => setAgentActivity(`${call.action} ${toolTargetOf(call)}…`),
                    onToolResult: (call, res) =>
                        view.webview.postMessage({
                            type: 'streamToken',
                            token: `\n\n[🔧 ${res.ok ? 'OK' : 'ERROR'} ${call.action} ${toolTargetOf(call)}]\n`,
                            model,
                            tabId
                        }),
                    onRethinking: () => setAgentActivity('razonando…'),
                    onBudgetExhausted: (steps) =>
                        view.webview.postMessage({
                            type: 'streamToken',
                            token: `\n\n🛑 Presupuesto de pasos del agente (${steps}) agotado — el modelo siguió pidiendo tools. Escribe un mensaje nuevo para continuar.\n`,
                            model,
                            tabId
                        })
                }
            },
            {
                initialMessages: buildChatMessages(history, systemWithDelegation, userContent, loopBudget),
                maxSteps,
                budgetTokens: loopBudget,
                signal: ctx.getAbort?.()?.signal
            }
        );

        // Wave 013/025 (paridad): abort y respuesta vacía cortan sin tocar el
        // historial; done/blocking/budget persisten el turno exactamente igual.
        // Wave 053: también limpian la status bar (antes quedaba "generando").
        if (result.reason === 'aborted' || result.reason === 'empty-reply') {
            clearAgentActivity();
            if (result.reason === 'aborted') {
                view.webview.postMessage({ type: 'streamAborted', model, tabId });
            }
            return;
        }

        const finalReply = result.finalReply;

        // Persist history (user turn + final assistant reply), keep the window fresh
        history = trimHistory(
            [...history, { role: 'user', content: userContent }, { role: 'assistant', content: finalReply }],
            loopBudget
        );
        if (history.length > 40) history = history.slice(-40);
        ctx.tabHistory.set(key, history);

        ctx.agentState.lastBotResponse = finalReply;
        // Wave 038: la clave del hilo queda en el estado para el fix de autoVerify.
        ctx.agentState.lastHistoryKey = key;
        clearAgentActivity();
        // wave 013: hostManaged=true → el webview NO re-dispatcha los tool
        // calls que este loop ya ejecutó (doble lectura + re-prompt duplicado).
        // Wave 062: si el loop paró en una tool bloqueante, el host NO la
        // ejecutó; el webview debe despacharla para mostrar la tarjeta.
        const hostManaged = result.reason !== 'blocking-tool';
        view.webview.postMessage({ type: 'streamComplete', model, tabId, hostManaged });
        await ctx.maybeAutoTriggerDiff(userPrompt, finalReply, extractedPath, includeActiveFile);
    } catch (err: unknown) {
        if (err instanceof Error && err.name === 'AbortError') {
            clearAgentActivity();
            view.webview.postMessage({ type: 'streamAborted', model, tabId });
            return;
        }
        clearAgentActivity();
        if (view) {
            view.webview.postMessage({
                type: 'streamError',
                model,
                tabId,
                error: `❌ Error en el bucle agente (${model}): ${errMsg(err)}`
            });
        }
    } finally {
        ctx.clearAbort();
    }
}

/**
 * Corre la suite del proyecto (cargo test / npm test) vía backend local /exec
 * después de aplicar cambios. Si falla, pide UNA corrección al modelo local
 * y muestra el diff propuesto (no se aplica automáticamente).
 */
export async function autoVerifyAndFix(ctx: AgentLoopContext): Promise<void> {
    const view = ctx.view;
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) return;

    // Req 3 (wave 012): limite de auto-correcciones consecutivas (3).
    _verifyIterations += 1;
    if (_verifyIterations > 3) {
        view?.webview.postMessage({
            type: 'streamToken',
            token: `\n🛑 Limite de auto-correcciones (3) alcanzado. Revisa los tests manualmente.\n`,
            model: ctx.agentState.lastModel,
            tabId: ctx.agentState.lastTabId
        });
        return;
    }
    const root = folders[0].uri;
    let cmd: string | null = null;
    try {
        await vscode.workspace.fs.stat(vscode.Uri.joinPath(root, 'Cargo.toml'));
        cmd = 'cargo';
    } catch {
        /* no rust */
    }
    if (!cmd) {
        try {
            await vscode.workspace.fs.stat(vscode.Uri.joinPath(root, 'package.json'));
            cmd = 'npm';
        } catch {
            /* no node */
        }
    }
    if (!cmd || !view) return;

    const model = ctx.agentState.lastModel || '';
    const tabId = ctx.agentState.lastTabId;
    view.webview.postMessage({
        type: 'streamToken',
        token: `\n\n🧪 Ejecutando ${cmd} test...\n`,
        model,
        tabId
    });

    try {
        // Wave 079: la verificación corre local en el workspace; el connector
        // no interviene (su allowlist es para sus propios agentes).
        const res = await runLocalCommand(cmd, ['test'], {
            cwd: root.fsPath,
            timeoutMs: 180000
        });
        const out: string = res.output || '';
        if (res.success) {
            _verifyIterations = 0;
            view.webview.postMessage({ type: 'streamToken', token: `✅ Tests pasaron.\n`, model, tabId });
            return;
        }
        if (!out.trim()) {
            view.webview.postMessage({
                type: 'streamToken',
                token: `⚠️ No se pudieron correr tests: ${res.error || 'error'}\n`,
                model,
                tabId
            });
            return;
        }
        const tail = out.split('\n').filter(Boolean).slice(-8).join('\n');
        view.webview.postMessage({
            type: 'streamToken',
            token: `❌ Tests fallaron:\n${tail.substring(0, 900)}\n`,
            model,
            tabId
        });

        if (ctx.agentState.lastModel && ctx.agentState.lastOllamaUrl) {
            view.webview.postMessage({
                type: 'streamToken',
                token: `\n🔧 Pidiendo una corrección al modelo local...\n`,
                model,
                tabId
            });
            const systemMsg =
                'You are an integrated coding agent in VS Code. Fix the failing tests by editing the relevant source file. Output ONLY the corrected code block with the file path as the first comment line.';
            const fixPrompt = `The project tests are failing after the last edit. Test output:\n${tail.substring(0, 1500)}\n\nAnalyze the failure and fix the code.`;
            await agentLoopOllama(
                ctx,
                systemMsg,
                fixPrompt,
                ctx.agentState.lastModel,
                ctx.agentState.lastOllamaUrl,
                fixPrompt,
                undefined,
                false,
                tabId,
                // Wave 038: el fix del turno escribe EN EL MISMO hilo.
                ctx.agentState.lastHistoryKey || tabId
            );
        }
    } catch {
        /* verificación best-effort */
    }
}

export async function compressMemory(
    view: vscode.WebviewView | undefined,
    historyText: string
): Promise<void> {
    if (!view) return;
    try {
        const wsName = vscode.workspace.workspaceFolders?.[0]?.name || 'default';
        // Guardar via backend local /memory/add (memoria nativa por proyecto, wave 009)
        const res = await fetchWithTimeout(
            `${getConnectorUrl()}/memory/add`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Client-Id': getClientId() },
                body: JSON.stringify({
                    project: wsName,
                    category: 'flow',
                    content: historyText,
                    tags: 'compressed,chat'
                })
            },
            15000
        );
        const data: GiskardResponse<unknown> | null = await res.json().catch(() => null);
        const msg =
            data && data.success
                ? '✓ Memoria BCF guardada exitosamente en el backend local (memoria nativa).'
                : `Error guardando memoria: ${(data && data.error) || 'error de conexión'}`;

        // Req 5 (wave 012): handoff comun — nodo de continuidad para otros agentes
        const handoffContent = historyText.length > 8000 ? historyText.slice(0, 8000) : historyText;
        await fetchWithTimeout(
            `${getConnectorUrl()}/memory/graph/add_node`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Client-Id': getClientId() },
                body: JSON.stringify({
                    type: 'handoff',
                    project: wsName,
                    title: `Handoff ${new Date().toISOString().slice(0, 10)}`,
                    description: handoffContent,
                    status: 'active'
                })
            },
            15000
        ).catch(() => null);
        view.webview.postMessage({ type: 'streamToken', token: `\n\n[Sistema]: ${msg}` });
        view.webview.postMessage({ type: 'streamComplete' });
    } catch (err: unknown) {
        view.webview.postMessage({ type: 'streamError', error: errMsg(err) });
    }
}

/** Fase 3b: user approved a [PLAN] — re-prompt the model to execute it step by step */
export async function approvePlan(
    ctx: AgentLoopContext,
    plan: string,
    model?: string,
    tabId?: string
): Promise<void> {
    if (!plan || !plan.trim()) return;
    const targetModel = model || ctx.firstEnabledModel();
    const executionPrompt = `El usuario ha APROBADO el siguiente plan. Ejecútalo ahora paso a paso: lee los archivos que necesites, haz los cambios propuestos y verifica. NO vuelvas a pedir aprobación.\n\n[PLAN APROBADO]:\n${plan}\n\nEjecuta el plan completo.`;
    await ctx.handlePrompt(executionPrompt, targetModel, false, 'none', tabId);
}
