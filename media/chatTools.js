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
    if (!Array.isArray(toolCalls) || toolCalls.length === 0) return;
    // Recuperación: si quedó "ocupada" sin fusible (p. ej. un harness sin
    // timers), un batch nuevo no debe quedarse esperando para siempre.
    if (_toolSeqBusy && !_toolSeqTimer) _toolSeqBusy = false;
    _toolSeqFuseRetries = 0;
    _toolCallQueue = (_toolCallQueue || []).concat(toolCalls);
    runNextQueuedTool();
}

/** Ejecuta la próxima tool de la cola y espera su resultado. */
function runNextQueuedTool() {
    if (_toolSeqBusy) return;
    const next = (_toolCallQueue || []).shift();
    if (!next) return;
    _toolSeqBusy = true;
    executeToolCall(next);
    scheduleQueueFuse();
}

/**
 * Fusible de la cola: si un resultado nunca llega, avanza la próxima tool.
 * NO avanza mientras hay una tarjeta de aprobación esperando decisión —
 * antes eso disparaba el `pip` antes de que existiera el venv.
 */
function scheduleQueueFuse() {
    if (typeof setTimeout !== 'function') return; // harness sin timers
    if (_toolSeqTimer && typeof clearTimeout === 'function') clearTimeout(_toolSeqTimer);
    _toolSeqTimer = setTimeout(function () {
        if (typeof _pendingApproval !== 'undefined' && _pendingApproval) {
            // Sigue esperando la tarjeta. Tope de reprogramaciones para no
            // recursar sin fin en harnesses con timers inmediatos.
            _toolSeqFuseRetries = (_toolSeqFuseRetries || 0) + 1;
            if (_toolSeqFuseRetries > 480) return;
            scheduleQueueFuse();
            return;
        }
        _toolSeqFuseRetries = 0;
        _toolSeqBusy = false;
        runNextQueuedTool();
    }, 45000);
}

/** Wave 091: al cambiar de chat la cola no debe arrastrar tools pendientes. */
function resetToolQueue() {
    _toolCallQueue = [];
    _toolSeqBusy = false;
    if (_toolSeqTimer && typeof clearTimeout === 'function') clearTimeout(_toolSeqTimer);
    _toolSeqTimer = null;
}

/** Cualquier resultado de tool libera la cola (lo llama chatToolResults). */
function resumeToolQueue() {
    if (typeof _toolSeqBusy === 'undefined' || !_toolSeqBusy) return;
    _toolSeqBusy = false;
    if (_toolSeqTimer && typeof clearTimeout === 'function') clearTimeout(_toolSeqTimer);
    runNextQueuedTool();
}

function executeToolCall(rawCall) {
    if (!rawCall) {
        resumeToolQueue();
        return;
    }
    {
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
        // Wave 081: las tools de efecto pueden fallar y el modelo tiene derecho
        // a reintentar UNA vez con los mismos argumentos (pip install que falló
        // por otra razón). Las de lectura se bloquean al segundo intento.
        const effectful = action === 'exec' || action === 'write_file' || action === 'edit_file';
        const maxSame = effectful ? 2 : 1;
        const entry = seenCalls
            ? seenCalls.filter(function (e) {
                  return e.key === callKey;
              })[0] || null
            : null;
        // Wave 100: `check` no se registra en el guard (ver abajo), así el
        // ciclo corregir→re-chequear puede repetirse en el mismo turno.
        if (entry && entry.count >= maxSame) {
            // Wave 087: un bloqueo realimentaba otra ronda y el modelo volvía a
            // pedir lo mismo (22 rondas de pip install en la corrida real).
            // Se permite UN aviso; al segundo bloqueo se corta el turno.
            entry.blocked = (entry.blocked || 0) + 1;
            if (entry.blocked > 1) {
                appendSystemMessage(
                    '⛔ <b>' +
                        escapeHtml(action) +
                        '</b> se repitió sin avanzar: bucle cortado. ' +
                        'Cambiá el modelo o reformulá el pedido (el resultado anterior sigue en el chat).',
                    '⛔'
                );
                if (typeof _readFilesBatch !== 'undefined') _readFilesBatch = [];
                resumeToolQueue();
                return;
            }
            const turnResults = typeof _turnToolResults === 'undefined' ? [] : _turnToolResults;
            const prev = turnResults
                .slice()
                .reverse()
                .find(function (t) {
                    return (
                        String(t.path || '').indexOf('repetida:') !== 0 &&
                        String(t.path || '').indexOf(String(call.path || '')) === 0
                    );
                });
            appendSystemMessage(
                '🔁 <b>' +
                    escapeHtml(action) +
                    '</b> ya se ejecutó con los mismos argumentos: no se repite. Se le pide al modelo que avance.',
                '🔁'
            );
            if (typeof queueToolFeedback !== 'function') {
                resumeToolQueue();
                return;
            }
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
        if (seenCalls && action !== 'check') {
            if (entry) entry.count++;
            else seenCalls.push({ key: callKey, count: 1 });
        }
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
                // Wave 079: el modelo manda todo en `command` ("python stats.py");
                // se separa para que el host reciba binario + args.
                var splitCmd =
                    typeof splitCommandLine === 'function'
                        ? splitCommandLine(call.command || '')
                        : { command: call.command || '', args: [] };
                var binCmd = splitCmd.command || call.command || '';
                if (cmdArgs.length === 0 && splitCmd.args.length > 0) cmdArgs = splitCmd.args;
                var cmdStr = (binCmd + ' ' + cmdArgs.join(' ')).trim();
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
                        command: binCmd,
                        args: cmdArgs,
                        id: Date.now()
                    });
                    break;
                }
                // Gate real (wave 012): sin aprobacion NO se ejecuta.
                showToolApprovalCard(
                    'Ejecutar comando: <code>' + escapeHtml(cmdStr) + '</code>',
                    'Se ejecuta en el workspace, sin shell (args literales), con timeout y jaula (bubblewrap) si el sandbox está activo.',
                    () => {
                        appendSystemMessage(
                            '✅ Aprobado: ejecutando <code>' + escapeHtml(cmdStr) + '</code>',
                            '💻'
                        );
                        vscode.postMessage({
                            type: 'toolExec',
                            command: binCmd,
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
            case 'check':
                if (typeof executeCheckCall === 'function') executeCheckCall(call);
                break;
            default: {
                // Wave 088: si es una tool MCP habilitada, la maneja chatMcpTool.
                if (typeof tryMcpToolCall === 'function' && tryMcpToolCall(action, call, rawCall)) {
                    break;
                }
                // Wave 080: el modelo llamaba tools de MCP (mcp_localhost_exec)
                // que el chat no puede invocar. El mensaje ahora le dice qué sí
                // puede usar, para que corrija en la siguiente ronda.
                const supported =
                    'read_file, write_file, edit_file, list_dir, search, glob, exec, check, plan';
                const mcpHint = /^mcp_/i.test(action || '')
                    ? ' Las tools de MCP todavía no están conectadas al chat: para comandos usá <code>exec</code>.'
                    : '';
                appendSystemMessage(
                    '⚠️ Acción de tool no soportada: <code>' +
                        escapeHtml(action || 'sin acción') +
                        '</code>.' +
                        mcpHint +
                        ' Disponibles: <code>' +
                        supported +
                        '</code>.',
                    '⚠️'
                );
                if (typeof queueToolFeedback === 'function') {
                    queueToolFeedback(
                        'tool no soportada ' + (action || ''),
                        'La tool "' +
                            (action || '') +
                            '" no existe (o todavía no está conectada) en este cliente. Tools disponibles: ' +
                            supported +
                            '. Para ejecutar un comando usá exec con {"command":"<binario>","args":["..."]}.'
                    );
                }
                break;
            }
        }
    }
}

function extractPlan(text) {
    if (!text) return null;
    const m = text.match(/\[PLAN\]([\s\S]*?)\[\/END_PLAN\]/);
    if (m && m[1] && m[1].trim()) return m[1].trim();
    return null;
}
