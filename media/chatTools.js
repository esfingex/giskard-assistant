/**
 * Giskard Assistant VSCode Extension — Célula webview: Tool Calls del Agente
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Extraída de chatUtils.js (wave E): parseo de tool calls, tarjeta de
 * aprobación, dispatch y plan. Scope global compartido (patrón wave 7b) —
 * carga DESPUÉS de chatUtils.js (usa escapeHtml y el estado del host).
 */

/**
 * Tarjeta de aprobacion para operaciones con efecto (exec, write_file).
 * Fail-closed: sin UI disponible NO se ejecuta. Timeout de 60s descarta.
 */
function showToolApprovalCard(title, detail, onApprove, onDeny, auditLabel) {
    const messagesDiv = document.getElementById('messages');
    if (!messagesDiv) {
        if (onDeny) onDeny();
        return;
    }
    // Wave 044: el ciclo completo de la tarjeta queda en el log persistente.
    postDiag('tarjeta de aprobación mostrada: ' + (auditLabel || title));
    let decided = false;
    let timedOut = false;
    const finish = (approve) => {
        if (decided) return;
        decided = true;
        _pendingApproval = false;
        div.remove();
        postDiag(
            timedOut
                ? 'tarjeta auto-descartada por timeout: ' + (auditLabel || title)
                : approve
                  ? 'APROBADA: ' + (auditLabel || title)
                  : 'descartada a mano: ' + (auditLabel || title),
            timedOut ? 'error' : 'info'
        );
        if (approve) {
            onApprove();
        } else if (onDeny) {
            onDeny();
        }
    };
    // Wave 043 (decisión del operador): sin límite por defecto — la tarjeta
    // espera hasta que decidas. Si el operador configuró
    // toolApprovalTimeout > 0, ahí sí hay auto-descarte con aviso visible.
    const timeoutSec = typeof _toolApprovalTimeout === 'number' ? _toolApprovalTimeout : 0;
    const timeoutHint =
        timeoutSec > 0
            ? `⏱ La petición se descarta en ${timeoutSec} segundos si no respondes.`
            : '⏳ Esperando tu decisión (sin límite de tiempo — Descartar cancela).';
    const div = document.createElement('div');
    div.className = 'msg bot system-tool-msg giskard-card';
    div.innerHTML =
        '<div class="giskard-card-title">Aprobación requerida</div>' +
        '<div class="giskard-card-body"><b>' +
        title +
        '</b><br>' +
        detail +
        '<div style="opacity:0.75;margin-top:4px;">' + timeoutHint + '</div>' +
        '</div>';
    const btnApprove = document.createElement('button');
    btnApprove.className = 'giskard-btn giskard-btn-primary';
    btnApprove.textContent = 'Aprobar';
    const btnDeny = document.createElement('button');
    btnDeny.className = 'giskard-btn giskard-btn-secondary';
    btnDeny.textContent = 'Descartar';
    btnApprove.onclick = () => finish(true);
    btnDeny.onclick = () => finish(false);
    const actions = document.createElement('div');
    actions.className = 'giskard-btn-row';
    actions.appendChild(btnApprove);
    actions.appendChild(btnDeny);
    div.appendChild(actions);
    messagesDiv.appendChild(div);
    messagesDiv.scrollTop = messagesDiv.scrollHeight;
    _pendingApproval = true;
    if (timeoutSec > 0) {
        setTimeout(() => {
            if (!decided) {
                timedOut = true;
                finish(false);
            }
        }, timeoutSec * 1000);
    }
}

/**
 * Normaliza las dos formas que emiten los modelos y que el parser acepta:
 *   { "action": "read_file", "path": "src/a.ts" }
 *   { "tool": "read_file", "args": { "path": "src/a.ts" } }
 * Tambien tolera args como string (path) y args-array en exec.
 */
function normalizeToolCall(call) {
    if (!call || typeof call !== 'object') return { action: '' };
    var rawArgs = call.args;
    var args =
        rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : call;
    var action = call.action || call.tool || args.action || args.tool || '';
    return {
        action: String(action).trim(),
        path:
            call.path ||
            args.path ||
            (typeof rawArgs === 'string' ? rawArgs : undefined),
        query: call.query || args.query,
        pattern: call.pattern || args.pattern,
        command: call.command || args.command,
        args: Array.isArray(rawArgs)
            ? rawArgs
            : Array.isArray(args.args)
              ? args.args
              : undefined,
        content: call.content || args.content,
        startLine: call.start_line ?? call.startLine ?? args.start_line ?? args.startLine,
        endLine: call.end_line ?? call.endLine ?? args.end_line ?? args.endLine,
        oldText: call.old_text || args.old_text || call.oldText || args.oldText,
        newText: call.new_text || args.new_text || call.newText || args.newText,
        replaceAll: Boolean(
            call.replace_all || args.replace_all || call.replaceAll || args.replaceAll
        )
    };
}

/** Clave de dedupe entre el parser de tags y el de JSON suelto. */
function toolCallKey(call) {
    return [
        call.action || '',
        call.path || '',
        call.query || '',
        call.pattern || '',
        call.command || '',
        Array.isArray(call.args) ? call.args.join(' ') : '',
        call.content || ''
    ].join('\u0000');
}

/** Alias conservadores: solo lectura y exec (que sigue pasando por aprobacion). */
var TOOL_ACTION_ALIASES = {
    read: 'read_file',
    readfile: 'read_file',
    read_file: 'read_file',
    cat: 'read_file',
    list: 'list_dir',
    ls: 'list_dir',
    listdir: 'list_dir',
    list_dir: 'list_dir',
    list_files: 'list_dir',
    list_directory: 'list_dir',
    search: 'search',
    grep: 'search',
    search_files: 'search',
    glob: 'glob',
    find_files: 'glob',
    exec: 'exec',
    execute: 'exec',
    run: 'exec',
    run_command: 'exec',
    shell: 'exec',
    bash: 'exec',
    write_file: 'write_file',
    edit_file: 'edit_file',
    editfile: 'edit_file',
    edit: 'edit_file',
    str_replace: 'edit_file',
    apply_edit: 'edit_file',
    patch: 'edit_file'
};

function canonicalToolAction(action) {
    var key = String(action || '')
        .trim()
        .toLowerCase();
    return TOOL_ACTION_ALIASES[key] || key;
}

function parseToolCalls(text) {
    const toolCalls = [];
    const removedRanges = [];
    if (!text) return { cleanText: '', toolCalls: [] };

    // 1. Formato [TOOL_CALL] ... [/END_TOOL] y <tool_call> ... </tool_call>
    //    Regex SEPARADAS por formato: un cierre de otro formato NO matchea.
    const bracketRe = /\[TOOL_CALL\]\s*([\s\S]*?)\s*\[\/END_TOOL\]/gi;
    const xmlRe = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gi;
    for (const re of [bracketRe, xmlRe]) {
        let match;
        while ((match = re.exec(text)) !== null) {
            removedRanges.push([match.index, match.index + match[0].length]);
            try {
                const call = normalizeToolCall(JSON.parse(match[1].trim()));
                if (call.action) toolCalls.push(call);
            } catch (e) {}
        }
    }

    // 2. Balanced brace JSON tool call parser for nested objects like {"tool":"read_file", "args":{"path":"..."}}
    //    También cubre el JSON suelto {"action":"list_dir","args":{...}} que emiten
    //    algunos modelos: se ejecuta igual y se oculta del texto visible.
    let idx = text.indexOf('{');
    while (idx !== -1) {
        let depth = 0;
        let endIdx = -1;
        for (let i = idx; i < text.length; i++) {
            if (text[i] === '{') depth++;
            else if (text[i] === '}') {
                depth--;
                if (depth === 0) {
                    endIdx = i;
                    break;
                }
            }
        }

        if (endIdx !== -1) {
            const candidateStr = text.substring(idx, endIdx + 1);
            try {
                const obj = JSON.parse(candidateStr);
                if (obj && typeof obj === 'object' && (obj.tool || obj.action)) {
                    const call = normalizeToolCall(obj);
                    if (
                        call.action &&
                        (call.path || call.query || call.pattern || call.command)
                    ) {
                        toolCalls.push(call);
                        removedRanges.push([idx, endIdx + 1]);
                    }
                }
            } catch (e) {}
        }
        idx = text.indexOf('{', idx + 1);
    }

    // Quita del texto visible los bloques de tool call (tags y JSON suelto).
    // Se fusionan rangos solapados y se eliminan de atrás hacia adelante para
    // no desplazar los índices.
    removedRanges.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const range of removedRanges) {
        const last = merged[merged.length - 1];
        if (last && range[0] <= last[1]) {
            last[1] = Math.max(last[1], range[1]);
        } else {
            merged.push([range[0], range[1]]);
        }
    }
    let cleanText = text;
    for (let i = merged.length - 1; i >= 0; i--) {
        cleanText = cleanText.slice(0, merged[i][0]) + cleanText.slice(merged[i][1]);
    }
    cleanText = cleanText
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    // Dedupe final: el JSON dentro de un tag lo ven ambos parsers; sin esto la
    // misma tool se despachaba dos veces (la primera como "accion desconocida").
    const seen = {};
    const uniqueCalls = [];
    for (const call of toolCalls) {
        const normalized = normalizeToolCall(call);
        if (!normalized.action) continue;
        const key = toolCallKey(normalized);
        if (seen[key]) continue;
        seen[key] = true;
        uniqueCalls.push(normalized);
    }
    return { cleanText, toolCalls: uniqueCalls };
}

function appendSystemMessage(html, icon) {
    const messagesDiv = document.getElementById('messages');
    if (!messagesDiv) return;
    const div = document.createElement('div');
    div.className = 'msg bot system-tool-msg';
    div.style.cssText = 'opacity:0.85;border-left:3px solid #38bdf8;padding-left:8px;font-size:10px;';
    div.innerHTML =
        '<span style="color:#38bdf8;font-weight:bold;">' + (icon || '🔧') + ' Sistema</span><br>' + html;
    messagesDiv.appendChild(div);
    messagesDiv.scrollTop = messagesDiv.scrollHeight;
}

/**
 * Pill compacta de actividad de tools (leer/listar/buscar/glob/exec).
 * Existe desde el commit de "activity stream pills", pero su definición se
 * perdió: los handlers de resultados llamaban a esta función inexistente y
 * lanzaban ReferenceError, dejando el chat pegado tras "Listando...".
 */
function appendActivityPill(html, icon) {
    const messagesDiv = document.getElementById('messages');
    if (!messagesDiv) return null;
    const div = document.createElement('div');
    div.className = 'msg bot activity-pill';
    div.style.cssText =
        'opacity:0.9;border-left:3px solid #38bdf8;padding:3px 8px;font-size:10px;align-self:flex-start;';
    div.innerHTML =
        '<span style="color:#38bdf8;font-weight:bold;">' + (icon || '🔧') + '</span> ' + html;
    messagesDiv.appendChild(div);
    messagesDiv.scrollTop = messagesDiv.scrollHeight;
    return div;
}

function dispatchToolCalls(toolCalls) {
    for (const rawCall of toolCalls) {
        const call = normalizeToolCall(rawCall);
        const action = canonicalToolAction(call.action);
        const args = call.args || call;
        switch (action) {
            case 'read_file':
                appendActivityPill('Leyendo <code>' + escapeHtml(call.path) + '</code>...', '📖');
                vscode.postMessage({
                    type: 'toolReadFile',
                    path: call.path,
                    id: Date.now(),
                    ...(call.startLine !== undefined ? { startLine: call.startLine } : {}),
                    ...(call.endLine !== undefined ? { endLine: call.endLine } : {})
                });
                break;
            case 'write_file': {
                const previewLen = String(call.content || '').length;
                const preview = String(call.content || '').slice(0, 200);
                // Modo 'auto': confianza sin tarjeta (setting giskard-assistant.toolPermissions)
                if (_toolPermissionMode === 'auto') {
                    appendSystemMessage(
                        '⚡ <b>auto-aprobado</b> (modo sin permisos): escribiendo <code>' +
                            escapeHtml(call.path) +
                            '</code>',
                        '📝'
                    );
                    vscode.postMessage({
                        type: 'toolWriteFile',
                        path: call.path,
                        content: call.content,
                        id: Date.now()
                    });
                    break;
                }
                // Gate real (wave 012): sin aprobacion NO se escribe.
                // Wave 028: rechazo/timeout → feedback al modelo, que deja de
                // asumir que la escritura ocurrió (texto truncado pre-wave).
                showToolApprovalCard(
                    'Escribir archivo: <code>' + escapeHtml(call.path) + '</code>',
                    'Contenido: <pre style="white-space:pre-wrap;max-height:80px;overflow:auto;margin:4px 0;">' +
                        escapeHtml(preview) +
                        (previewLen > 200 ? '…' : '') +
                        '</pre>',
                    () => {
                        appendSystemMessage(
                            '✅ Aprobado: escribiendo <code>' + escapeHtml(call.path) + '</code>...',
                            '📝'
                        );
                        vscode.postMessage({
                            type: 'toolWriteFile',
                            path: call.path,
                            content: call.content,
                            id: Date.now()
                        });
                    },
                    () => {
                        appendSystemMessage(
                            '⛔ Escritura descartada por el usuario para <code>' +
                                escapeHtml(call.path) +
                                '</code>.',
                            '🛡️'
                        );
                        queueToolFeedback(
                            'write_file ' + (call.path || ''),
                            'ERROR: el usuario descartó la escritura de ' +
                                (call.path || '') +
                                ' (no respondió la tarjeta de aprobación). El archivo NO fue escrito; continúa tu respuesta sin él.'
                        );
                    }
                );
                break;
            }
            case 'edit_file': {
                // Wave 033: edición quirúrgica old_text→new_text. La tarjeta
                // muestra el antes/después (fail-closed como write_file) y el
                // rechazo/timeout re-inyecta feedback al modelo (wave 028).
                var oldPreview = String(call.oldText || '').slice(0, 300);
                var newPreview = String(call.newText || '').slice(0, 300);
                showToolApprovalCard(
                    'Editar archivo: <code>' + escapeHtml(call.path) + '</code>',
                    'old_text →<pre style="white-space:pre-wrap;max-height:80px;overflow:auto;margin:4px 0;">' +
                        escapeHtml(oldPreview) +
                        '</pre>new_text →<pre style="white-space:pre-wrap;max-height:80px;overflow:auto;margin:4px 0;">' +
                        escapeHtml(newPreview) +
                        '</pre>' +
                        (call.replaceAll ? '<div>⚠️ replaceAll: reemplaza TODAS las ocurrencias.</div>' : ''),
                    () => {
                        appendSystemMessage(
                            '✅ Aprobado: editando <code>' + escapeHtml(call.path) + '</code>...',
                            '📝'
                        );
                        vscode.postMessage({
                            type: 'toolEditFile',
                            path: call.path,
                            oldText: call.oldText,
                            newText: call.newText,
                            replaceAll: Boolean(call.replaceAll),
                            id: Date.now()
                        });
                    },
                    () => {
                        appendSystemMessage(
                            '⛔ Edición descartada por el usuario para <code>' +
                                escapeHtml(call.path) +
                                '</code>.',
                            '🛡️'
                        );
                        queueToolFeedback(
                            'edit_file ' + (call.path || ''),
                            'ERROR: el usuario descartó la edición de ' +
                                (call.path || '') +
                                ' (no respondió la tarjeta de aprobación). El archivo NO fue modificado; continúa sin él.'
                        );
                    }
                );
                break;
            }
            case 'list_dir':
                appendActivityPill('Listando <code>' + escapeHtml(call.path || '.') + '</code>...', '📂');
                vscode.postMessage({ type: 'toolListDir', path: call.path || '.', id: Date.now() });
                break;
            case 'search':
                appendActivityPill('Buscando <code>' + escapeHtml(call.query || '') + '</code>...', '🔍');
                vscode.postMessage({ type: 'toolSearch', query: call.query || '', id: Date.now() });
                break;
            case 'glob':
                appendActivityPill(
                    'Glob <code>' + escapeHtml(call.pattern || '**/*') + '</code>...',
                    '🗂️'
                );
                vscode.postMessage({ type: 'toolGlob', pattern: call.pattern || '**/*', id: Date.now() });
                break;
            case 'exec': {
                var cmdArgs = Array.isArray(call.args)
                    ? call.args
                    : Array.isArray(args.args)
                      ? args.args
                      : [];
                var cmdStr = (call.command || '') + ' ' + cmdArgs.join(' ');
                // Modo 'auto': confianza sin tarjeta (setting giskard-assistant.toolPermissions)
                if (_toolPermissionMode === 'auto') {
                    appendSystemMessage(
                        '⚡ <b>auto-aprobado</b> (modo sin permisos): <code>' + escapeHtml(cmdStr) + '</code>',
                        '💻'
                    );
                    vscode.postMessage({
                        type: 'toolExec',
                        command: call.command,
                        args: cmdArgs,
                        id: Date.now()
                    });
                    break;
                }
                // Gate real (wave 012): sin aprobacion NO se ejecuta.
                showToolApprovalCard(
                    'Ejecutar comando: <code>' + escapeHtml(cmdStr) + '</code>',
                    'Se ejecutara en el sandbox de giskard-sys (jail de rutas y whitelist).',
                    () => {
                        appendSystemMessage(
                            '✅ Aprobado: ejecutando <code>' + escapeHtml(cmdStr) + '</code>',
                            '💻'
                        );
                        vscode.postMessage({
                            type: 'toolExec',
                            command: call.command,
                            args: cmdArgs,
                            id: Date.now()
                        });
                    },
                    () => {
                        appendSystemMessage(
                            '⛔ Comando descartado por el usuario: <code>' + escapeHtml(cmdStr) + '</code>.',
                            '🛡️'
                        );
                        queueToolFeedback(
                            'exec ' + (call.command || ''),
                            'ERROR: el usuario descartó la ejecución de ' +
                                cmdStr +
                                ' (no respondió la tarjeta de aprobación). El comando NO corrió; continúa sin él.'
                        );
                    }
                );
                break;
            }
            default:
                appendSystemMessage(
                    '⚠️ Acción de tool no soportada: <code>' +
                        escapeHtml(action || 'sin acción') +
                        '</code>',
                    '⚠️'
                );
        }
    }
}

function extractPlan(text) {
    if (!text) return null;
    const m = text.match(/\[PLAN\]([\s\S]*?)\[\/END_PLAN\]/);
    if (m && m[1] && m[1].trim()) return m[1].trim();
    return null;
}
