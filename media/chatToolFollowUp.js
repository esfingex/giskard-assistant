/**
 * Giskard Assistant — Webview: follow-up de tools
 * Wave 061: extraído de chatMessages.js.
 */

function buildToolFollowUp() {
    var budget = Math.max(512, _toolContextTokens || 16000);
    var header = '[Contexto de tools del turno: archivos y resultados leidos del workspace]\n\n';
    var done = '';
    if (_turnToolCalls && _turnToolCalls.length > 0) {
        var doneNames = _turnToolCalls.map(function (k) {
            return String(k).split('|')[0];
        });
        var uniq = [];
        for (var d = 0; d < doneNames.length; d++) {
            if (uniq.indexOf(doneNames[d]) === -1) uniq.push(doneNames[d]);
        }
        done =
            '\n\n[Tools ya ejecutadas en este turno — NO las repitas con los mismos argumentos]: ' +
            uniq.join(', ');
    }
    var footer =
        done +
        '\n\nCon base en este contexto, responde a la solicitud original del usuario:\n' +
        _lastUserPrompt;
    var truncMarker = '\n... [recortado por presupuesto de tokens]';
    var kept = [];
    var omitted = [];
    var truncated = 0;
    // Reserva el peor caso de la nota de omisiones para que nunca empuje fuera
    // al bloque mas reciente (la pregunta vive en el footer y no se recorta).
    var allPaths = _turnToolResults.map(function (entry) {
        return entry.path;
    });
    var maxPreview = allPaths.slice(0, 10).join(', ') + (allPaths.length > 10 ? ', ...' : '');
    var maxNote =
        '\n\n[' +
        allPaths.length +
        ' resultado(s) omitido(s) por presupuesto de tokens: ' +
        maxPreview +
        '. Si los necesitas, vuelve a pedirlos por ruta.]';
    var remaining = budget - estimateTokens(header) - estimateTokens(footer) - estimateTokens(maxNote);

    /** Ensambla header + bloques + nota de omisiones + pregunta original. */
    function assemble(blocks, omittedPaths) {
        var note = '';
        if (omittedPaths.length > 0) {
            var preview = omittedPaths.slice(0, 10).join(', ') + (omittedPaths.length > 10 ? ', ...' : '');
            note =
                '\n\n[' +
                omittedPaths.length +
                ' resultado(s) omitido(s) por presupuesto de tokens: ' +
                preview +
                '. Si los necesitas, vuelve a pedirlos por ruta.]';
        }
        var body = blocks
            .map(function (entry) {
                return entry.block;
            })
            .join('\n\n');
        return { text: header + body + note + footer, note: note };
    }

    // Mas reciente primero: si no entra todo, se conserva lo ultimo leido
    // (normalmente lo mas relevante) y se reportan las rutas omitidas.
    for (var i = _turnToolResults.length - 1; i >= 0; i--) {
        var item = _turnToolResults[i];
        var prefix = 'File `' + item.path + '`:\n```\n';
        var suffix = '\n```';
        var block = prefix + item.content + suffix;
        var cost = estimateTokens(block) + 2;
        if (cost <= remaining) {
            kept.unshift({ path: item.path, block: block });
            remaining -= cost;
            continue;
        }
        var overhead = estimateTokens(prefix) + estimateTokens(suffix) + estimateTokens(truncMarker) + 2;
        var available = remaining - overhead;
        if (available > 64) {
            var partial = prefix + sliceTextByTokens(item.content, available) + truncMarker + suffix;
            kept.unshift({ path: item.path, block: partial });
            remaining -= estimateTokens(partial) + 2;
            truncated++;
        } else {
            omitted.unshift(item.path);
        }
    }

    var built = assemble(kept, omitted);
    // La reserva de la nota es un peor caso; si aun asi el ensamblado se pasa
    // (rutas gigantes), se sueltan los bloques mas viejos antes que la pregunta
    // (que vive en el footer y nunca debe recortarse).
    while (estimateTokens(built.text) > budget && kept.length > 1) {
        omitted.unshift(kept.shift().path);
        built = assemble(kept, omitted);
    }
    if (estimateTokens(built.text) > budget) {
        // Ultimo recurso (nota/pregunta gigantes): recorta el contexto y
        // conserva la pregunta del usuario al final.
        var footerTokens = estimateTokens(footer);
        var contextBudget = Math.max(64, budget - footerTokens);
        var context =
            header +
            kept
                .map(function (entry) {
                    return entry.block;
                })
                .join('\n\n') +
            built.note;
        built = { text: sliceTextByTokens(context, contextBudget) + footer, note: built.note };
    }
    return {
        text: built.text,
        used: Math.max(0, estimateTokens(built.text) - estimateTokens(footer)),
        budget: budget,
        omitted: omitted.length,
        truncated: truncated
    };
}

/**
 * Wave 134: el modelo emitió un tool call que ningún parser entiende (sopa de
 * tags nativos). Se re-pide el call con el formato exacto UNA vez por turno
 * del usuario; a la segunda se avisa y se corta (anti-loop). Devuelve true si
 * re-envió.
 */
var MALFORMED_TOOL_RETRY_PROMPT =
    'Tu respuesta anterior contiene un tool call mal formado: no se pudo interpretar ni ejecutar. ' +
    'Vuelve a emitir SOLO el tool call, sin texto ni explicaciones alrededor, copiando esta ' +
    'estructura exacta (un bloque por tool):\n' +
    '[TOOL_CALL]{"tool":"<nombre>","args":{<argumentos JSON>}}[/END_TOOL]';

function retryMalformedToolCall(model) {
    var name = String(model || '').replace(/</g, '&lt;');
    if (_malformedToolRetries >= 1) {
        appendSystemMessage(
            '⚠️ <code>' +
                name +
                '</code> emitió dos veces un tool call mal formado y no se pudo ejecutar. ' +
                'El texto crudo quedó en la burbuja: probá con otro modelo o pedile la respuesta sin usar tools.',
            '⚠️'
        );
        return false;
    }
    _malformedToolRetries++;
    appendSystemMessage(
        '🔧 <code>' +
            name +
            '</code> emitió un tool call mal formado. Reintento pidiéndole el formato exacto…',
        '🔧'
    );
    if (promptInput) {
        promptInput.value = MALFORMED_TOOL_RETRY_PROMPT;
        setTimeout(function () {
            send(true); // isAutoFollowUp=true: conserva la pregunta original del turno
        }, 300);
    }
    return true;
}
