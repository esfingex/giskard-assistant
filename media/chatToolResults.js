/**
 * Giskard Assistant VSCode Extension — Module: Resultados de tools del webview
 * Copyright (C) 2025-2026 Giskard Project
 *
 * Wave 026: extraido de chatRouter.js (size gate). Pills + re-inyeccion
 * de resultados/errores al modelo (queueToolFeedback, wave 016).
 */

/**
 * Encola el resultado de una tool (éxito o error) para re-inyectarlo al
 * modelo. Antes los errores solo pintaban un pill y cortaban el turno: el
 * modelo nunca se enteraba del fallo y el chat quedaba pegado tras
 * "Listando...". Ahora el error vuelve al loop para que pueda corregir.
 */
function queueToolFeedback(label, content) {
    recordToolResult(label, content);
    if (_readFileTimer) clearTimeout(_readFileTimer);
    _readFileTimer = setTimeout(flushToolBatch, 600);
}

function handleToolResultMessage(message) {
    switch (message.type) {
        case 'toolReadFileResult':
            if (message.error) {
                appendActivityPill(
                    '❌ Error reading <code>' +
                        escapeHtml(message.path) +
                        '</code>: ' +
                        escapeHtml(message.error),
                    '❌'
                );
                queueToolFeedback(
                    'read_file ' + (message.path || ''),
                    'ERROR leyendo el archivo: ' + message.error
                );
            } else {
                // Wave 073: leer para explorar NO debe abrir el archivo en el
                // editor (con un barrido de 20 archivos te llena de pestañas).
                // Sólo write_file / diff abren, que es cuando estás editando.
                appendActivityPill(
                    'Read 1 file ➔ <code>' +
                        escapeHtml(message.path) +
                        '</code> (' +
                        (message.content || '').length +
                        ' chars)',
                    '🔍'
                );
                recordToolResult(message.path, message.content);
                if (_readFileTimer) clearTimeout(_readFileTimer);
                _readFileTimer = setTimeout(flushToolBatch, 600);
            }
            break;

        case 'toolMcpResult':
            // Wave 088: resultado de una tool MCP invocada de verdad.
            if (message.error) {
                appendActivityPill(
                    '❌ MCP <code>' + escapeHtml(message.tool) + '</code>: ' + escapeHtml(message.error),
                    '🧩'
                );
                queueToolFeedback(
                    'mcp ' + (message.tool || ''),
                    'ERROR invocando la tool MCP ' + (message.tool || '') + ': ' + message.error
                );
            } else {
                appendActivityPill(
                    '🧩 MCP <code>' +
                        escapeHtml(message.tool) +
                        '</code> — ' +
                        String(message.output || '').length +
                        ' chars',
                    '🧩'
                );
                recordToolResult('mcp ' + (message.tool || ''), message.output || '(sin salida)');
                if (_readFileTimer) clearTimeout(_readFileTimer);
                _readFileTimer = setTimeout(function () {
                    flushToolBatch();
                }, 600);
            }
            break;

        case 'toolListDirResult':
            if (message.error) {
                appendActivityPill(
                    '❌ Error listando <code>' +
                        escapeHtml(message.path) +
                        '</code>: ' +
                        escapeHtml(message.error),
                    '❌'
                );
                queueToolFeedback(
                    'list_dir ' + (message.path || '.'),
                    'ERROR listando el directorio: ' + message.error
                );
            } else {
                appendActivityPill(
                    '📂 <code>' +
                        escapeHtml(message.path) +
                        '</code> — ' +
                        (message.listing ? message.listing.split('\n').length : 0) +
                        ' entradas',
                    '📂'
                );
                recordToolResult(message.path + ' (listado)', message.listing || '(vacío)');
                if (_readFileTimer) clearTimeout(_readFileTimer);
                _readFileTimer = setTimeout(function () {
                    flushToolBatch();
                }, 600);
            }
            break;

        case 'toolSearchResult':
            if (message.error) {
                appendActivityPill('❌ Error buscando: ' + escapeHtml(message.error), '❌');
                queueToolFeedback('search ' + (message.query || ''), 'ERROR buscando: ' + message.error);
            } else {
                var sFiles = Array.isArray(message.files) ? message.files : [];
                appendActivityPill(
                    '🔍 «' + escapeHtml(message.query) + '» → ' + sFiles.length + ' resultados',
                    '🔍'
                );
                recordToolResult(
                    'search:' + message.query,
                    sFiles.length ? sFiles.join('\n') : '(sin resultados)'
                );
                if (_readFileTimer) clearTimeout(_readFileTimer);
                _readFileTimer = setTimeout(function () {
                    flushToolBatch();
                }, 600);
            }
            break;

        case 'toolWebSearchResult':
            if (message.error) {
                appendActivityPill('❌ Error en web_search: ' + escapeHtml(message.error), '❌');
                queueToolFeedback(
                    'web_search ' + (message.query || ''),
                    'ERROR en web_search: ' + message.error
                );
            } else {
                appendActivityPill('🌐 web_search «' + escapeHtml(message.query || '') + '» OK', '🌐');
                recordToolResult('web_search:' + (message.query || ''), message.output || '(sin resultados)');
                if (_readFileTimer) clearTimeout(_readFileTimer);
                _readFileTimer = setTimeout(function () {
                    flushToolBatch();
                }, 600);
            }
            break;

        case 'toolWebFetchResult':
            if (message.error) {
                appendActivityPill('❌ Error en web_fetch: ' + escapeHtml(message.error), '❌');
                queueToolFeedback('web_fetch ' + (message.url || ''), 'ERROR en web_fetch: ' + message.error);
            } else {
                appendActivityPill('🌐 web_fetch ' + escapeHtml(message.url || '') + ' OK', '🌐');
                recordToolResult('web_fetch:' + (message.url || ''), message.output || '(página vacía)');
                if (_readFileTimer) clearTimeout(_readFileTimer);
                _readFileTimer = setTimeout(function () {
                    flushToolBatch();
                }, 600);
            }
            break;

        case 'toolGlobResult':
            if (message.error) {
                appendActivityPill('❌ Error en glob: ' + escapeHtml(message.error), '❌');
                queueToolFeedback('glob ' + (message.pattern || '**/*'), 'ERROR en glob: ' + message.error);
            } else {
                var gFiles = Array.isArray(message.files) ? message.files : [];
                appendActivityPill(
                    '🗂️ ' + escapeHtml(message.pattern || '**/*') + ' → ' + gFiles.length + ' archivos',
                    '🗂️'
                );
                recordToolResult(
                    'glob:' + (message.pattern || '**/*'),
                    gFiles.length ? gFiles.join('\n') : '(sin resultados)'
                );
                if (_readFileTimer) clearTimeout(_readFileTimer);
                _readFileTimer = setTimeout(function () {
                    flushToolBatch();
                }, 600);
            }
            break;

        case 'toolWriteFileResult':
            if (message.error) {
                appendActivityPill(
                    '❌ Error aplicando diff a <code>' +
                        escapeHtml(message.path) +
                        '</code>: ' +
                        escapeHtml(message.error),
                    '❌'
                );
                queueToolFeedback(
                    'write_file ' + (message.path || ''),
                    'ERROR aplicando cambios: ' + message.error
                );
            } else if (message.diffOpened) {
                appendActivityPill(
                    'Abierto cambio in-place para <code>' +
                        escapeHtml(message.path) +
                        '</code> — Acepta o rechaza en el editor.',
                    '📝'
                );
            } else if (message.success) {
                appendActivityPill('Cambios aplicados a <code>' + escapeHtml(message.path) + '</code>', '✅');
                // Wave 062: el modelo debe saber que la aprobación se aplicó;
                // sin esto el turno moría y el archivo quedaba sin contexto.
                queueToolFeedback(
                    'write_file ' + (message.path || ''),
                    'OK: el archivo fue escrito — ' +
                        (message.path || '') +
                        '. El contenido ya está en disco; podés releerlo si necesitás confirmar.'
                );
                // Wave 100: auto-chequeo opcional tras escribir (setting).
                if (typeof maybeAutoCheckAfterWrite === 'function') maybeAutoCheckAfterWrite(message);
            }
            break;

        case 'toolCheckResult':
            // Wave 100: chequeo del proyecto → tarjeta + feedback al modelo.
            if (typeof handleToolCheckResult === 'function') handleToolCheckResult(message);
            break;

        case 'toolEditFileResult':
            if (message.error) {
                appendActivityPill(
                    'Error editando <code>' +
                        escapeHtml(message.path) +
                        '</code>: ' +
                        escapeHtml(message.error),
                    '❌'
                );
                queueToolFeedback(
                    'edit_file ' + (message.path || ''),
                    'ERROR editando el archivo: ' + message.error
                );
            } else if (message.success) {
                appendActivityPill(
                    'Editar <code>' +
                        escapeHtml(message.path) +
                        '</code> — ' +
                        (message.count || 1) +
                        ' reemplazo(s) aplicado(s) en el editor (undo disponible).',
                    '📝'
                );
                queueToolFeedback(
                    'edit_file ' + (message.path || ''),
                    'OK: la edición fue aplicada — ' +
                        (message.count || 1) +
                        ' reemplazo(s). El archivo cambió; podés releerlo si necesitás confirmar.'
                );
            }
            break;

        case 'toolExecResult':
            if (message.error) {
                // Wave 028: el ícono ya es ❌ — el prefijo en el texto lo
                // duplicaba ("❌ ❌ Error ejecutando…").
                appendActivityPill('Error ejecutando: ' + escapeHtml(message.error), '❌');
                queueToolFeedback(
                    'exec ' + (message.command || ''),
                    'ERROR ejecutando comando: ' + message.error
                );
            } else {
                appendActivityPill(
                    'Ejecutó comando en terminal:<br><pre style="font-size:9px;margin:4px 0;max-height:120px;overflow:auto;">' +
                        escapeHtml(message.output || '(sin salida)') +
                        '</pre>',
                    '⚡'
                );
                // Wave 062: devolver el resultado al modelo para que continúe.
                queueToolFeedback(
                    'exec ' + (message.command || ''),
                    'OK: comando ejecutado. Salida:\n' +
                        String(message.output || '(sin salida)').slice(0, 8000)
                );
            }
            break;
    }
    // Wave 089: la próxima tool del batch espera este resultado.
    if (typeof resumeToolQueue === 'function') resumeToolQueue();
}
