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
import * as fs from 'fs';
import {
    GiskardResponse,
    fetchWithTimeout,
    getClientId,
    getConnectorUrl,
    getExclusionPatterns
} from '../core/api';
import { isExcludedPath } from '../core/exclusions';
import { isAllowedProjectRulePath } from '../core/security';
import { buildChatMessages, trimHistory, ChatMessage } from '../core/contextWindow';
import { calculateLoopBudget } from '../core/agentBudget';
import { clampToolRounds, DEFAULT_MAX_TOOL_ROUNDS } from '../core/toolBudget';
import { runAgentLoopCore, toolTargetOf } from '../core/agentLoopCore';
import { readGiskardEnvelope } from '../core/httpJson';
import { executeReadOnlyTool } from './toolHandlers';
import { setAgentActivity, clearAgentActivity } from './statusBar';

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

// ── Caché de memoria de proyecto (60s) ────────────────────────────────────────
let _projectMemoryCache: { at: number; text: string | null } | null = null;

/**
 * Lee las reglas del proyecto abierto (AGENTS.md, CLAUDE.md, .cursorrules,
 * README.md) y las devuelve como bloque de texto acotado para inyectar
 * en el system header. Sin archivos de reglas devuelve ''.
 */
export async function loadProjectRules(): Promise<string> {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) return '';
    const root = folders[0].uri;
    // Sin realpath no podemos distinguir un archivo de reglas legítimo de un
    // symlink a ~/.ssh o a un .env: se falla cerrado en esquemas no-file.
    if (root.scheme !== 'file') return '';
    const rootReal = await fs.promises.realpath(root.fsPath).catch(() => null);
    if (!rootReal) return '';
    // Wave 040: .giskard/instructions.md = instrucciones PERSONALIZADAS del
    // operador (conducta/formato a medida) — se inyectan junto a las reglas.
    const names = ['AGENTS.md', 'CLAUDE.md', '.cursorrules', 'README.md', '.giskard/instructions.md'];
    const patterns = getExclusionPatterns();
    const parts: string[] = [];
    for (const n of names) {
        try {
            const uri = vscode.Uri.joinPath(root, n);
            if (isExcludedPath(vscode.workspace.asRelativePath(uri, false), patterns)) continue;
            // Wave 052: el contenido de estos archivos viaja al modelo remoto.
            // Un symlink dentro del repo podía apuntar a ~/.ssh/id_rsa o a un
            // .env externo; se lee el destino real solo si queda dentro del
            // workspace real y no es una ruta sensible.
            const real = await fs.promises.realpath(uri.fsPath);
            if (!isAllowedProjectRulePath(rootReal, real)) continue;
            const data = await vscode.workspace.fs.readFile(vscode.Uri.file(real));
            const text = new TextDecoder().decode(data);
            const capped = text.slice(0, 2500);
            if (capped.trim()) parts.push(`-- ${n} --\n${capped}`);
        } catch {
            /* el archivo no existe, o su destino no es legible */
        }
    }
    return parts.join('\n\n');
}

/**
 * Req 5 (wave 012): lee la memoria nativa del proyecto (memorias y
 * decisiones recientes) desde giskard-sys para continuidad de sesion.
 * Cacheada 60s.
 */
export async function fetchProjectMemory(): Promise<string | null> {
    const now = Date.now();
    if (_projectMemoryCache && now - _projectMemoryCache.at < 60000) {
        return _projectMemoryCache.text;
    }
    const wsName = vscode.workspace.workspaceFolders?.[0]?.name || '';
    if (!wsName) {
        return null;
    }
    try {
        const url = `${getConnectorUrl()}/memory/graph?filter=project:${encodeURIComponent(wsName)}&limit=3`;
        const res = await fetchWithTimeout(url, { headers: { 'X-Client-Id': getClientId() } }, 8000).catch(
            () => null
        );
        if (!res || !res.ok) {
            _projectMemoryCache = { at: now, text: null };
            return null;
        }
        type GraphNodes = { nodes?: Array<{ kind?: string; title?: string; content?: string }> };
        const data: GiskardResponse<GraphNodes> | null = await res.json().catch(() => null);
        const nodes = data && data.data && data.data.nodes;
        if (!Array.isArray(nodes) || nodes.length === 0) {
            _projectMemoryCache = { at: now, text: null };
            return null;
        }
        const lines = nodes
            .map((n: any) => `- [${n.kind}] ${n.title ? n.title + ': ' : ''}${n.content}`)
            .join('\n');
        _projectMemoryCache = { at: now, text: lines };
        return lines;
    } catch {
        _projectMemoryCache = { at: now, text: null };
        return null;
    }
}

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
    const maxSteps = resolveMaxAgentSteps();
    ctx.agentState.lastModel = model;
    ctx.agentState.lastOllamaUrl = ollamaUrl;
    // Wave 038: la clave del hilo la decide el host (conoce el proveedor
    // exacto); con Continuity=OFF es la pestaña pura (byte-idéntico).
    const key = historyKey || tabId || '_main';
    let history = ctx.tabHistory.get(key) || [];
    // Presupuesto dinámico unificado (wave 029): core/agentBudget.ts.
    const overrides = ctx.getOverrides?.(model);
    const loopBudget = calculateLoopBudget(
        model,
        { numCtx: overrides?.numCtx, numPredict: overrides?.numPredict },
        8192
    ).inputBudget;
    // Wave 057: una lectura no debe comerse más de ~25% del presupuesto.
    const maxReadChars = Math.max(2000, Math.min(24000, Math.floor(loopBudget * 0.25 * 3.2)));

    try {
        // Wave 056: el protocolo de delegación solo existe en el loop local y
        // solo si el operador lo habilitó; el webview remoto no lo ve.
        const systemWithDelegation = opencodeDelegationEnabled()
            ? `${system}\n\n${OPENCODE_DELEGATION_PROTOCOL}`
            : system;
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
                budgetTokens: loopBudget
            }
        );

        // Wave 013/025 (paridad): abort y respuesta vacía cortan sin tocar el
        // historial; done/blocking/budget persisten el turno exactamente igual.
        // Wave 053: también limpian la status bar (antes quedaba "generando").
        if (result.reason === 'aborted' || result.reason === 'empty-reply') {
            clearAgentActivity();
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
        view.webview.postMessage({ type: 'streamComplete', model, tabId, hostManaged: true });
        await ctx.maybeAutoTriggerDiff(userPrompt, finalReply, extractedPath, includeActiveFile);
    } catch (err: any) {
        if (err.name === 'AbortError') {
            clearAgentActivity();
            return;
        }
        clearAgentActivity();
        if (view) {
            view.webview.postMessage({
                type: 'streamError',
                model,
                tabId,
                error: `❌ Error en el bucle agente (${model}): ${err?.message || err}`
            });
        }
    } finally {
        ctx.clearAbort();
    }
}

/**
 * Corre la suite del proyecto (cargo test / npm test) vía giskard-sys /exec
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
        const res = await fetchWithTimeout(
            `${getConnectorUrl()}/exec`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Client-Id': getClientId() },
                body: JSON.stringify({
                    command: cmd,
                    args: ['test'],
                    // Wave 034: /exec corre en el cwd del backend — sin cwd
                    // explícito, npm no encontraba package.json ("Missing
                    // script: test") y el verificador perseguía fallos
                    // fantasmas hasta techar el límite (flood 🛑).
                    cwd: root.fsPath
                })
            },
            180000
        );
        const data = await readGiskardEnvelope(res);
        if (!data || !data.success) {
            view.webview.postMessage({
                type: 'streamToken',
                token: `⚠️ No se pudieron correr tests: ${(data && data.error) || 'error'}\n`,
                model,
                tabId
            });
            return;
        }
        const out: string = typeof data.data === 'string' ? data.data : '';
        if (out.includes('EXIT CODE: 0')) {
            _verifyIterations = 0;
            view.webview.postMessage({ type: 'streamToken', token: `✅ Tests pasaron.\n`, model, tabId });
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
        // Guardar via giskard-sys /memory/add (memoria nativa por proyecto, wave 009)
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
                ? '✓ Memoria BCF guardada exitosamente en giskard-sys (memoria nativa).'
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
    } catch (err: any) {
        view.webview.postMessage({ type: 'streamError', error: err.message });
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
