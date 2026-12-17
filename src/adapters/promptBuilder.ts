/**
 * Giskard Assistant VSCode Extension — Adapter: Prompt Builder
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Funciones puras de contexto explícito — cero `this`. Extraídas de
 * promptHandlers.ts (wave B) para mantener cada adapter ≤500 líneas.
 */

import * as vscode from 'vscode';
import { ConnectionModelsGroup, getExclusionPatterns } from '../core/api';
import { isExcludedPath } from '../core/exclusions';
import { isSensitivePath } from '../core/security';
import { DEFAULT_EXCLUDE_DIRS } from '../core/constants';
import { ConnectionStore } from '../core/connectionStore';
import { fetchProjectMemory } from './agentLoop';
import { extractCodeBlocks } from './toolApply';
import { openDiff } from './diffHandlers';
import type { PromptHost } from './promptHandlers';

/** Regex de apertura de archivo dentro del prompt (ej: "abre src/api.ts"). */
export function extractOpenFileTarget(prompt: string): string | undefined {
    const fileMatch = prompt.match(
        /(?:abre|open|edita|modifica)\s+(?:el\s+archivo\s+|file\s+)?([a-zA-Z0-9_\-./]+\.[a-zA-Z0-9]+)/i
    );
    return fileMatch && fileMatch[1] ? fileMatch[1] : undefined;
}

/** Flujo conversacional de apply ("aplícala", "hazlo", "sí"...) sobre la última respuesta. */
export async function maybeApplyLastResponse(
    host: PromptHost,
    prompt: string,
    model: string,
    tabId: string | undefined,
    targetPathMatch?: string
): Promise<boolean> {
    const view = host.getView();
    if (!view) return false;
    const APPLY_LAST_REGEX =
        /^\s*(?:hazla|hazlo|ap[lí]ca(?:la|lo|r)?|s[ií]|yes|do it|ejecuta(?:lo|la)?|a[pú]ntalo|aplica|perfecto!?|ok!?|dale!?|listo!?|excelente!?|procede|proceed|apply(?:\s+it)?|use(?:\s+it)?|use\s+that|implement(?:\s+it)?)\s*$/i;
    if (!APPLY_LAST_REGEX.test(prompt.trim()) || !host.agentState.lastBotResponse.trim()) return false;

    const blocks = extractCodeBlocks(host.agentState.lastBotResponse);
    if (blocks.length === 0) return false;

    view.webview.postMessage({
        type: 'streamToken',
        token: '📦 Aplicando código propuesto en el editor...',
        model,
        tabId
    });
    view.webview.postMessage({ type: 'streamComplete', model, tabId });

    let best = blocks[0];
    for (const b of blocks) {
        if (b.filePath) {
            best = b;
            break;
        }
        if (b.code.length > best.code.length) best = b;
    }
    await openDiff(host.diffCtx(), best.code, best.filePath || targetPathMatch);
    return true;
}

/** Header de capacidades del agente (contrato de salida esperado del modelo). */
export const SYSTEM_CAPABILITIES_HEADER = `[VS CODE AGENT CAPABILITIES]: You are an integrated coding agent in VS Code.
• REASONING & THINKING: Put step-by-step internal reasoning inside <thinking>...</thinking> tags before providing your answer.
• HARD RULE (file creation): if the user asks you to create, write or save a file, you MUST emit a write_file tool call. Answering with the file content pasted in the chat instead of a tool call counts as a FAILED task.
• TOOL EXECUTION: Emit tool calls as <tool_call>{"action": "read_file", "path": "src/extension.ts"}</tool_call> or [TOOL_CALL] {"tool": "read_file", "args": {"path": "src/extension.ts"}} [/END_TOOL]. Always wrap the JSON in one of those tags; never leave a bare JSON object in the visible answer.
• TO READ A LARGE FILE IN PARTS: add "start_line" and "end_line" (1-based, inclusive) to read_file, e.g. {"path":"src/extension.ts","start_line":1,"end_line":200}. The result reports total_lines and, if truncated, [truncated: next_start=N]; request that next range instead of the whole file.
• PATHS: Use workspace-relative paths (e.g. "src/extension.ts"). Absolute paths inside the workspace are accepted, but relative is preferred.
• TO CREATE OR OVERWRITE A FILE: Emit [TOOL_CALL] {"tool":"write_file","args":{"path":"pdf_to_text.py","content":"<full file content>"}} [/END_TOOL]. The user approves the write and the file is created on disk — do NOT paste the whole file in the chat when the user asked you to create it. Only when you are just showing a snippet or a diff, use a fenced code block and put the relative path as a comment on line 1 (e.g. // src/extension.ts).
• TO EDIT SURGICALLY (PREFERRED for small changes): Emit [TOOL_CALL] {"tool":"edit_file","args":{"path":"src/extension.ts","old_text":"<old block exactly as in the file, including indentation and line breaks>","new_text":"<replacement>"}} [/END_TOOL]. old_text must match BYTE-FOR-BYTE (read the file first). If it appears 0 times or more than once, the tool reports an error with the count — provide a larger unique block or add "replace_all": true. Only 1-2 occurrences per call; do not rewrite whole files.
• TO RUN A COMMAND: Emit [TOOL_CALL] {"tool": "exec", "args": {"command": "python3", "args": ["script.py"]}} [/END_TOOL]. The user approves it; it runs in the workspace with no shell.
• DELEGACIÓN A SUBAGENTE MULTI-TURNO: opencode_delegate devuelve 'ses <id>' en su salida. Para CONTINUAR esa conversación con el subagente (profundizar, pedir detalle), reenviá con args.sessionId = ese id. Cada prompt nuevo sin sessionId crea un subagente fresco.
• TO SEARCH THE WEB: Emit [TOOL_CALL] {"tool": "web_search", "args": {"query": "paracetamol chile precio"}} [/END_TOOL]. Usa SearXNG local (sin API keys). Úsala cuando el usuario pida buscar en internet, o cuando necesites datos frescos/externos al workspace.
• TO READ A WEB PAGE: Emit [TOOL_CALL] {"tool": "web_fetch", "args": {"url": "https://ejemplo.cl/pagina"}} [/END_TOOL]. Devuelve texto plano de la página (http/https).
• TO SEE EDITOR PROBLEMS: Emit [TOOL_CALL] {"tool": "get_diagnostics", "args": {}} [/END_TOOL]. Devuelve los errores y warnings del panel Problemas (tsc/eslint/pylance). Lazo cerrado: corregí con edit_file y volvé a mirar hasta que la lista esté limpia — el panel es la verdad, no tu memoria.
• MCP: las tools listadas en [HERRAMIENTAS MCP ACTIVAS] se invocan con {"tool":"<nombre-exacto>","args":{...}}; el usuario aprueba cada llamada. Usá el nombre tal cual figura, sin prefijo mcp_.
• CALIDAD DE CÓDIGO: después de escribir o editar, verificá con la tool check: [TOOL_CALL] {"tool":"check","args":{"path":"archivo.ext"}} [/END_TOOL]. Usá primero los diagnósticos del editor (ESLint/Pylance/rust-analyzer/gopls si están instalados); si no hay language server, check corre el chequeo del proyecto. Si falla: releé el archivo, corregí con edit_file y volvé a llamar a check. Para TESTS (pytest, node --test, cargo test, go test) usá exec: un diagnóstico no reemplaza correr la suite. No afirmes que está bien sin una pasada en verde.
• EJEMPLO EXACTO de tool call bien formada (copiá la estructura literal): [TOOL_CALL]{"tool":"read_file","args":{"path":"src/main.py"}}[/END_TOOL] — comillas escapadas, sin saltos de línea literales dentro de los strings.
• PYTHON SIN INLINE CON BLOQUES (regla dura): python -c "..." solo para líneas simples SIN bloques (sin for/while/with/def/if de más de una línea). Si el script tiene bloques o supera ~6 líneas: (1) write_file a scratch/nombre.py con el código COMPLETO e indentado, (2) exec con .venv/bin/python scratch/nombre.py (o python3 scratch/nombre.py si no hay venv). El JSON de args pierde la indentación con facilidad — los archivos no.
• AUTONOMÍA ANTE ERRORES: si un comando falla, LEÉ el error y reaccioná distinto — módulo faltante → creá/usá un venv (.venv/bin/python, uv pip install X); error de sintaxis → corregí el código; python gestionado por la distro → nunca pip global. NO repitas el mismo comando sin cambios. Si después de 2 intentos no lo resolvés, preguntale al operador con opciones concretas.
• DEPENDENCIAS Y ENTORNOS: si el gestor de paquetes bloquea la instalación global (PEP 668 "externally managed", EACCES al instalar con npm -g, permisos del sistema…), la respuesta es SIEMPRE un entorno local al proyecto y sus binarios, no forzar el global:
  - Python: "python3 -m venv .venv" + ".venv/bin/pip install X" + ".venv/bin/python script.py".
  - Node: dependencias locales ("npm install X" sin -g) + "npx X" o "npm run".
  - Rust: "cargo add X" (el binario vive en target/).
  - Ruby: "bundle exec". Go: "go mod"/"go run".
  Nunca uses sudo, --break-system-packages ni un shell intermedio ("bash -c"): pasá el binario directo del entorno.
• TO LIST A DIRECTORY: Emit [TOOL_CALL] {"tool": "list_dir", "args": {"path": "src"}} [/END_TOOL].
• TO SEARCH FILE CONTENTS: Emit [TOOL_CALL] {"tool": "search", "args": {"query": "functionName"}} [/END_TOOL].
• TO GLOB FILES: Emit [TOOL_CALL] {"tool": "glob", "args": {"pattern": "src/**/*.ts"}} [/END_TOOL].
• TO PROPOSE A PLAN BEFORE EDITING: Wrap your plan in [PLAN] ... [/END_PLAN] and WAIT for the user to approve it before emitting tool calls or code blocks.
• RICH OUTPUT FORMATTING: Use structured GitHub Markdown, fenced code blocks with language tags, diff code blocks for changes, tables, and callouts (> [!NOTE], > [!TIP], > [!IMPORTANT], > [!WARNING]).
• FILE EXCLUSIONS: The workspace has exclusions configured (${DEFAULT_EXCLUDE_DIRS.join(', ')}, plus any user patterns). Tools hide excluded entries and reject excluded reads; if a tool reports "excluido", do not retry it — continue with other files.
• OUTPUT DISCIPLINE (long analyses): Stay on the user's task — do not re-analyze from scratch what was already discussed. Prefer tables and short bullet sections over prose walls; cap reports at ~400 lines. Never print a whole file unless explicitly asked; quote only the relevant lines. Do not invent file paths, sizes, line counts or metrics you did not verify with tools — if you did not measure it, say so.
• WHEN IMPLEMENTING: make the minimal change that satisfies the request; state which files you touched; if a verification tool or test exists, run it and report the real output. If a previous attempt failed, read the failure message and fix THAT — do not restart the whole analysis.\n\n`;

/** Nombres de display por tag de proveedor (antes inline en handlePrompt). */
export const PROVIDER_DISPLAY_NAMES: Record<string, string> = {
    NVIDIA: 'NVIDIA NIM API',
    OPENAI: 'OpenAI API',
    DEEPSEEK: 'DeepSeek API',
    KIMI: 'Kimi API',
    OPENROUTER: 'OpenRouter API',
    ANTHROPIC: 'Anthropic API',
    GEMINI: 'Google Gemini API',
    GOOGLE: 'Google Gemini API',
    CUSTOM: 'Custom OpenAI-compatible API',
    GROQ: 'Groq API',
    MISTRAL: 'Mistral API',
    COHERE: 'Cohere API',
    HF: 'Hugging Face API'
};

export interface SystemHeaderInputs {
    projectRules: string | null;
    isGiskardActive: boolean;
    giskardUrl: string;
    mcpContext: string | null;
}

/** Construye el system header completo: reglas + capacidades + memoria + MCP/seguridad. */
export async function buildSystemHeader(inputs: SystemHeaderInputs): Promise<string> {
    const { projectRules, isGiskardActive, giskardUrl, mcpContext } = inputs;
    let header = projectRules ? `[PROJECT RULES — sigue estas reglas del proyecto]\n${projectRules}\n\n` : '';
    header += SYSTEM_CAPABILITIES_HEADER;

    // Req 5 (wave 012): handoff comun — inyecta la memoria del proyecto
    // (memorias y decisiones recientes) desde backend local cuando esta activo.
    if (isGiskardActive) {
        const projectMemory = await fetchProjectMemory();
        if (projectMemory) {
            header += `[PROJECT MEMORY (backend local) — decisiones y recuerdos recientes del proyecto, respetalos]\n${projectMemory}\n`;
        }
        header += `[Capa de Seguridad del Backend Local (${giskardUrl}): ACTIVA | Sandbox Jail + Grafo LTM + Auditoría RTK]\n`;
    }

    if (mcpContext) {
        header += `${mcpContext}\n`;
    } else if (!isGiskardActive) {
        header += `[Modo Chat Estándar: Sin herramientas MCP ni backend local activos]\n`;
    }

    return header;
}

/** Inyección pasiva del contexto de workspace (carpeta activa). */
export function injectWorkspacePrefix(fullPrompt: string): string {
    const folders = vscode.workspace.workspaceFolders;
    if (folders && folders.length > 0) {
        const activeFolder = folders[0];
        return `[Proyecto Activo VSCode: ${activeFolder.name} (${activeFolder.uri.fsPath})]\n${fullPrompt}`;
    }
    return fullPrompt;
}

/** Adjunta el archivo activo al prompt (si includeActiveFile y hay editor válido). */
export function includeActiveFileContext(
    fullPrompt: string,
    maxContext: number,
    targetModel: string
): string {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.scheme !== 'file') return fullPrompt;

    const relPath = vscode.workspace.asRelativePath(editor.document.uri);

    if (isExcludedPath(vscode.workspace.asRelativePath(editor.document.uri, false), getExclusionPatterns())) {
        return fullPrompt;
    }

    // Wave 052: defensa en profundidad — un .env/clave abierto no viaja al
    // proveedor aunque el toggle de archivo activo se reactive en el futuro.
    if (isSensitivePath(relPath) || isSensitivePath(editor.document.uri.fsPath)) {
        return fullPrompt;
    }

    let docText = editor.document.getText();
    const fileName = editor.document.fileName;

    const maxFileChars = Math.max(4000, (maxContext - 3000) * 3.5);
    if (docText.length > maxFileChars) {
        docText =
            docText.substring(0, maxFileChars) +
            `\n\n... [Contenido truncado para no exceder la ventana de contexto de ${maxContext.toLocaleString()} tokens del modelo ${targetModel}]`;
    }

    let out = `[Archivo Activo: ${fileName}]\n\`\`\`\n${docText}\n\`\`\`\n\n${fullPrompt}`;
    out += `\n\n[INSTRUCCION PARA LA IA]: Cuando propongas cambios de codigo, incluye SIEMPRE en la primera linea del bloque de codigo un comentario con la ruta relativa del archivo, por ejemplo: // ${relPath}`;
    return out;
}

// ─── Resolución de proveedor destino ────────────────────────────────────────

export interface PromptTarget {
    isRemoteConnection: boolean;
    resolvedRemoteUrl: string;
    apiKey: string;
    targetTag: string;
    targetConnId: number | undefined;
}

/** Intelligent Connection-Aware Provider Resolution (antes inline en handlePrompt). */
export async function resolvePromptTarget(
    store: ConnectionStore,
    targetModel: string,
    connGroup: ConnectionModelsGroup | undefined
): Promise<PromptTarget> {
    let isRemoteConnection: boolean;
    let resolvedRemoteUrl = '';
    let apiKey = '';
    let targetTag: string;
    let targetConnId: number | undefined = undefined;

    const isExplicitLocal =
        targetModel.startsWith('local:') || targetModel.startsWith('hf.co/') || targetModel.endsWith('.gguf');

    if (targetModel.startsWith('local:')) {
        isRemoteConnection = false;
        targetTag = 'ollama';
    } else if (targetModel.startsWith('remote:')) {
        isRemoteConnection = true;
        targetTag = 'remote';
    } else if (connGroup) {
        const targetConn = store.getAll().find((c) => c.id === connGroup.connectionId);
        const isLocalGroup =
            connGroup.connectionTag === 'giskard-sys' ||
            connGroup.connectionTag === 'ollama' ||
            targetConn?.type === 'local';
        isRemoteConnection = !isLocalGroup;
        targetTag = connGroup.connectionTag;
        targetConnId = connGroup.connectionId;
        resolvedRemoteUrl = connGroup.connectionUrl;
    } else if (!isExplicitLocal) {
        const vendorTag = targetModel.includes('/') ? targetModel.split('/')[0].toLowerCase() : 'remote';
        const tagMatchConn = store.getConnectionByTag(vendorTag);
        const anyRemoteConn =
            tagMatchConn || store.getActiveRemote() || store.getAll().find((c) => c.type === 'remote');

        if (anyRemoteConn) {
            isRemoteConnection = true;
            targetTag = anyRemoteConn.tag;
            targetConnId = anyRemoteConn.id;
            resolvedRemoteUrl = anyRemoteConn.url;
        } else {
            isRemoteConnection = false;
            targetTag = 'giskard-sys';
        }
    } else {
        isRemoteConnection = false;
        targetTag = targetModel.startsWith('local:') ? 'ollama' : 'giskard-sys';
    }

    if (isRemoteConnection) {
        if (targetConnId) {
            apiKey = (await store.getApiKey(targetConnId)) || '';
        }
        if (!apiKey) {
            const resolved = await store.getAnyRemoteApiKey(targetTag);
            if (resolved) {
                apiKey = resolved.apiKey;
                if (resolved.url) resolvedRemoteUrl = resolved.url;
            }
        }
    } else if (targetConnId) {
        apiKey = (await store.getApiKey(targetConnId)) || '';
    }

    return { isRemoteConnection, resolvedRemoteUrl, apiKey, targetTag, targetConnId };
}

// ─── Parseo de tokens SSE (formatos multi-proveedor) ────────────────────────

/** Extrae el token de contenido de un chunk SSE JSON — cubre los formatos
 * OpenAI (delta/message), reasoning_content/thinking, Ollama (response) y strings. */
import { SseJson } from '../core/chatTransport';

export function extractSseContentToken(json: unknown): string {
    if (typeof json === 'string') return json;
    const j = json as SseJson;
    const choice = j?.choices && j.choices[0];
    const delta = choice?.delta;
    const msg = choice?.message;
    return (
        String(delta?.content ?? '') ||
        String(delta?.reasoning_content ?? '') ||
        String(delta?.thinking ?? '') ||
        String(msg?.content ?? '') ||
        String(msg?.reasoning_content ?? '') ||
        String(j?.content ?? '') ||
        String(j?.response ?? '') ||
        String(j?.thinking ?? '') ||
        ''
    );
}
