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
        '<div style="opacity:0.75;margin-top:4px;">' +
        timeoutHint +
        '</div>' +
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
    div.innerHTML = '<span style="color:#38bdf8;font-weight:bold;">' + (icon || '🔧') + '</span> ' + html;
    messagesDiv.appendChild(div);
    messagesDiv.scrollTop = messagesDiv.scrollHeight;
    return div;
}

function dispatchToolCalls(toolCalls) {
    for (const rawCall of toolCalls) {
        const call = normalizeToolCall(rawCall);
        const action = canonicalToolAction(call.action);
        const args = call.args || call;
        // Wave 072: anti-repeticion. Visto en vivo: nemotron llamo 24 veces a
        // list_dir con los mismos argumentos y quemo todas las rondas. Si la
        // tool ya corrio en este turno, no se re-ejecuta: se le devuelve el
        // resultado que ya tenia y se le pide avanzar.
        // Los harness de test cargan este archivo sin chatState/chatUtils.
        const seenCalls = typeof _turnToolCalls === 'undefined' ? null : _turnToolCalls;
        const callKey = turnToolCallKey(action, call);
        if (seenCalls && seenCalls.indexOf(callKey) !== -1) {
            const turnResults = typeof _turnToolResults === 'undefined' ? [] : _turnToolResults;
            const prev = turnResults
                .slice()
                .reverse()
                .find(function (t) {
                    return String(t.path || '').indexOf(String(call.path || '')) === 0;
                });
            appendSystemMessage(
                '🔁 <b>' +
                    escapeHtml(action) +
                    '</b> ya se ejecutó con los mismos argumentos: no se repite. Se le pide al modelo que avance.',
                '🔁'
            );
            if (typeof queueToolFeedback !== 'function') return;
            queueToolFeedback(
                'repetida:' + action,
                'La tool ' +
                    action +
                    ' ya se ejecutó en este turno con los mismos argumentos.\nResultado que ya tenés:\n' +
                    (prev ? prev.content : '(disponible en el contexto anterior)') +
                    '\n\nNO vuelvas a llamarla. Continúa con el siguiente paso de la tarea del usuario.'
            );
            return;
        }
        if (seenCalls) seenCalls.push(callKey);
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
                appendActivityPill('Glob <code>' + escapeHtml(call.pattern || '**/*') + '</code>...', '🗂️');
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
                        '⚡ <b>auto-aprobado</b> (modo sin permisos): <code>' +
                            escapeHtml(cmdStr) +
                            '</code>',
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
                    '⚠️ Acción de tool no soportada: <code>' + escapeHtml(action || 'sin acción') + '</code>',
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
