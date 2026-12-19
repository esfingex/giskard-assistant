/**
 * Giskard Assistant — Webview: parser de tool calls (wave 068)
 * Extraído de chatTools.js para mantener el archivo bajo 500 líneas.
 * Tolera tags sin cierre (respuestas cortadas por finish_reason=length) y
 * JSON con llaves dentro de strings.
 */

function normalizeToolCall(call) {
    if (!call || typeof call !== 'object') return { action: '' };
    var rawArgs = call.args || call.arguments;
    // OpenAI-style: {"name":"check","arguments":"{\\"path\\":...}"}
    if (typeof rawArgs === 'string' && /^\s*\{/.test(rawArgs)) {
        try {
            rawArgs = JSON.parse(rawArgs);
        } catch (e) {
            /* queda como string (path) */
        }
    }
    var args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : call;
    var action = call.action || call.tool || call.name || args.action || args.tool || args.name || '';
    return {
        action: String(action).trim(),
        path: call.path || args.path || (typeof rawArgs === 'string' ? rawArgs : undefined),
        query: call.query || args.query,
        pattern: call.pattern || args.pattern,
        command: call.command || args.command,
        args: Array.isArray(rawArgs) ? rawArgs : Array.isArray(args.args) ? args.args : undefined,
        // Wave 088: los args objeto (tools MCP) se perdían al normalizar.
        // Idempotente: el dedupe y el dispatch vuelven a normalizar.
        argsObject:
            call.argsObject ||
            (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : undefined),
        content: call.content || args.content,
        startLine: call.start_line ?? call.startLine ?? args.start_line ?? args.startLine,
        endLine: call.end_line ?? call.endLine ?? args.end_line ?? args.endLine,
        oldText: call.old_text || args.old_text || call.oldText || args.oldText,
        newText: call.new_text || args.new_text || call.newText || args.newText,
        replaceAll: Boolean(call.replace_all || args.replace_all || call.replaceAll || args.replaceAll)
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
    // Wave 075: nombres que usan Copilot/OpenAI y que el modelo emite aunque
    // no sean nuestras tools (visto en vivo: "Acción de tool no soportada").
    run_in_terminal: 'exec',
    run_terminal_command: 'exec',
    execute_command: 'exec',
    terminal: 'exec',
    cmd: 'exec',
    write_file: 'write_file',
    writefile: 'write_file',
    write: 'write_file',
    create: 'write_file',
    create_file: 'write_file',
    createfile: 'write_file',
    new_file: 'write_file',
    save: 'write_file',
    save_file: 'write_file',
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

/**
 * Extrae el objeto JSON balanceado desde `startIndex`, ignorando llaves
 * dentro de strings (wave 068). Devuelve null si está truncado.
 */
function extractBalancedJson(text, startIndex) {
    if (text[startIndex] !== '{') return null;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = startIndex; i < text.length; i++) {
        const ch = text[i];
        if (inString) {
            if (escaped) escaped = false;
            else if (ch === '\\') escaped = true;
            else if (ch === '"') inString = false;
            continue;
        }
        if (ch === '"') {
            inString = true;
            continue;
        }
        if (ch === '{') depth++;
        else if (ch === '}') {
            depth--;
            if (depth === 0) return text.slice(startIndex, i + 1);
        }
    }
    return null;
}

/**
 * Wave 075: algunos modelos escapan comillas simples (\') dentro del JSON, lo
 * que lo hace inválido (visto en vivo con nemotron: el `write_file` se perdía).
 * Se sanea y se reintenta antes de descartar la tool call.
 */
function parseToolJson(jsonText) {
    if (!jsonText) return null;
    try {
        return JSON.parse(jsonText);
    } catch (e) {}
    try {
        return JSON.parse(repairJsonEscapes(jsonText));
    } catch (e) {}
    // Wave 129: newlines literales dentro de strings (el caso nemotron)
    try {
        return JSON.parse(repairJsonEscapes(repairJsonLiteralNewlines(jsonText)));
    } catch (e) {}
    return null;
}

/**
 * Wave 075: sanea escapes inválidos dentro de strings JSON. Los modelos
 * escriben código Python/JS crudo y dejan `\d`, `\s` o `\'` — JSON sólo
 * admite " \\ / b f n r t u. `\'` se interpreta como comilla literal; el
 * resto se duplica para que llegue como barra invertida real.
 */
function repairJsonEscapes(text) {
    var valid = '"\\/bfnrtu';
    var out = '';
    var inString = false;
    for (var i = 0; i < text.length; i++) {
        var ch = text[i];
        if (!inString) {
            if (ch === '"') inString = true;
            out += ch;
            continue;
        }
        if (ch === '\\') {
            var next = text[i + 1];
            if (next === undefined) {
                out += '\\\\';
                continue;
            }
            if (next === "'" || next === '`') {
                out += next;
                i++;
                continue;
            }
            if (valid.indexOf(next) === -1) {
                out += '\\\\' + next;
                i++;
                continue;
            }
            out += ch + next;
            i++;
            continue;
        }
        if (ch === '"') inString = false;
        out += ch;
    }
    return out;
}

/**
 * Repara un sobre JSON truncado por finish_reason=length: el string puede
 * estar completo pero faltan una o dos `}` de cierre. Solo repara si NO
 * quedó un string abierto (si el corte fue dentro del contenido, no adivina).
 */
function repairJsonEnvelope(text, startIndex) {
    if (text[startIndex] !== '{') return null;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = startIndex; i < text.length; i++) {
        const ch = text[i];
        if (inString) {
            if (escaped) escaped = false;
            else if (ch === '\\') escaped = true;
            else if (ch === '"') inString = false;
            continue;
        }
        if (ch === '"') inString = true;
        else if (ch === '{') depth++;
        else if (ch === '}') depth--;
    }
    if (inString || depth <= 0) return null;
    return text.slice(startIndex) + '}'.repeat(depth);
}

/**
 * Wave 134: la respuesta PARECE un tool call pero parseToolCalls no encontró
 * ninguno (gramática nativa revuelta, cierre huérfano). Caso real
 * (nemotron-3.5-super-vl, 2026-12-18): sopa de tags arg_key/arg_value que
 * quedó pegada en el chat como si fuera la respuesta final.
 *
 * Señal conservadora (gemela de core/toolCalls.ts looksLikeMalformedToolCall):
 * los tags deben pesar ≥ 40% del texto sin espacios. Una respuesta que
 * explica el formato con un ejemplo entre prosa no se marca. Los tags se
 * arman por concatenación (la gramática cruda no vive acá).
 */
var _toolTagRe = new RegExp(
    [
        '</?' + 'tool_call' + '\\b[^>]*>',
        '</?' + 'arg_(?:key|value|type)>',
        '\\[/?' + 'END_TOOL' + '\\]',
        '\\[TOOL_CALL\\]',
        '<[｜|]\\s*DSML[^>]*>'
    ].join('|'),
    'gi'
);

function looksLikeMalformedToolCall(text) {
    var compact = String(text || '').replace(/\s+/g, '');
    if (!compact) return false;
    var tags = compact.match(_toolTagRe) || [];
    var tagChars = 0;
    for (var i = 0; i < tags.length; i++) tagChars += tags[i].length;
    return tagChars > 0 && tagChars / compact.length >= 0.4;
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
                let call = normalizeToolCall(parseToolJson(match[1].trim()));
                // Wave 130: write_file con JSON roto (comillas sin escapar en content)
                if (!call.action && /write_file/.test(match[1])) {
                    const rep = repairWriteFileBody(match[1]);
                    if (rep && rep.path) {
                        call = normalizeToolCall({
                            tool: 'write_file',
                            path: rep.path,
                            content: rep.content
                        });
                    }
                }
                if (call.action) toolCalls.push(call);
            } catch (e) {}
        }
    }

    // 1c. Wave 110: gramáticas nativas — DeepSeek DSML y GLM nativo (pares
    //     arg_key/arg_value). El JSON envuelto en el tag de GLM ya lo cubren
    //     bracketRe/xmlRe; acá van las que el JSON parser no entiende. Los
    //     tags se arman por concatenación: la gramática cruda no vive acá.
    var gOpen = '<' + 'tool_call' + '>';
    var gClose = '</' + 'tool_call' + '>';
    var dsmlRe = new RegExp(
        '<\\s*[｜|]\\s*DSML[｜|]\\s*invoke\\s+name\\s*=\\s*"([^"]+)"\\s*>([\\s\\S]*?)<\\s*/\\s*[｜|]\\s*DSML[｜|]\\s*invoke\\s*>',
        'g'
    );
    var dsmlParamRe = new RegExp(
        '<\\s*[｜|]\\s*DSML[｜|]\\s*(\\w+)[^>]*?name\\s*=\\s*"([^"]+)"\\s*>([\\s\\S]*?)<\\s*/\\s*[｜|]\\s*DSML[｜|]\\s*\\1\\s*>',
        'g'
    );
    var glmRe = new RegExp(
        gOpen + '\\s*([^\\s<{][^<\\n]*?)?\\s*(<arg_key>[\\s\\S]*?)(?:' + gClose + '|$)',
        'g'
    );
    var pairRe = new RegExp(
        '<arg_key>([\\s\\S]*?)<\\/arg_key>\\s*<arg_value>([\\s\\S]*?)<\\/arg_value>',
        'g'
    );
    var zeroRe = new RegExp(gOpen + '\\s*([a-zA-Z0-9_.\\-]+)\\s*' + gClose, 'g');
    function coerceNativeValue(raw) {
        var t = String(raw).trim();
        if (!t) return '';
        try {
            return JSON.parse(t);
        } catch (e) {
            return raw;
        }
    }
    function nativeArgsFrom(pairsText) {
        var args = {};
        var pm;
        pairRe.lastIndex = 0;
        while ((pm = pairRe.exec(pairsText)) !== null) {
            var k = pm[1].trim();
            if (!(k in args)) args[k] = coerceNativeValue(pm[2]);
        }
        return args;
    }
    var dsmlMatch;
    while ((dsmlMatch = dsmlRe.exec(text)) !== null) {
        var argsD = {};
        var pD;
        dsmlParamRe.lastIndex = 0;
        while ((pD = dsmlParamRe.exec(dsmlMatch[2])) !== null) {
            if (!(pD[2] in argsD)) argsD[pD[2]] = coerceNativeValue(pD[3]);
        }
        var callD = normalizeToolCall({ tool: dsmlMatch[1], args: argsD });
        if (callD.action) {
            toolCalls.push(callD);
            removedRanges.push([dsmlMatch.index, dsmlMatch.index + dsmlMatch[0].length]);
        }
    }
    var glmMatch;
    while ((glmMatch = glmRe.exec(text)) !== null) {
        if (!glmMatch[1]) continue;
        var callG = normalizeToolCall({ tool: glmMatch[1].trim(), args: nativeArgsFrom(glmMatch[2]) });
        if (callG.action) {
            toolCalls.push(callG);
            removedRanges.push([glmMatch.index, glmMatch.index + glmMatch[0].length]);
        }
    }
    var zeroMatch;
    while ((zeroMatch = zeroRe.exec(text)) !== null) {
        var callZ = normalizeToolCall({ tool: zeroMatch[1], args: {} });
        if (callZ.action) {
            toolCalls.push(callZ);
            removedRanges.push([zeroMatch.index, zeroMatch.index + zeroMatch[0].length]);
        }
    }

    // 1b. Wave 068: tag SIN cierre. NIM/otros cortan la respuesta por
    // finish_reason=length y dejan `<tool_call>{...}` sin `</tool_call>`.
    // Tomamos el JSON balanceado (ignorando llaves dentro de strings).
    // Wave 075: un modelo puede emitir VARIOS tags sin cierre en la misma
    // respuesta (visto en vivo: write_file + run_in_terminal). Antes se tomaba
    // sólo el último (lastIndexOf) y la escritura se perdía.
    for (const tag of ['<tool_call>', '[TOOL_CALL]']) {
        let from = 0;
        while (from < text.length) {
            const open = text.indexOf(tag, from);
            if (open < 0) break;
            const after = text.slice(open + tag.length);
            const brace = after.indexOf('{');
            if (brace < 0) {
                from = open + tag.length;
                continue;
            }
            const jsonText = extractBalancedJson(after, brace);
            if (!jsonText) {
                from = open + tag.length;
                continue;
            }
            const absStart = open + tag.length + brace;
            const absEnd = absStart + jsonText.length;
            const covered = removedRanges.some(function (r) {
                return absStart >= r[0] && absEnd <= r[1];
            });
            if (!covered) {
                try {
                    const call = normalizeToolCall(parseToolJson(jsonText));
                    if (call.action) {
                        toolCalls.push(call);
                        removedRanges.push([open, absEnd]);
                    }
                } catch (e) {}
            }
            from = absEnd;
        }
        // Fallback: el último tag puede estar truncado (finish_reason=length).
        const lastOpen = text.lastIndexOf(tag);
        if (lastOpen < 0) continue;
        const close = tag === '<tool_call>' ? '</tool_call>' : '[/END_TOOL]';
        if (text.indexOf(close, lastOpen) !== -1) continue;
        const afterLast = text.slice(lastOpen + tag.length);
        const braceLast = afterLast.indexOf('{');
        if (braceLast < 0) continue;
        if (extractBalancedJson(afterLast, braceLast)) continue;
        const repairedJson = repairJsonEnvelope(afterLast, braceLast);
        if (!repairedJson) continue;
        try {
            const call = normalizeToolCall(parseToolJson(repairedJson));
            if (call.action) {
                toolCalls.push(call);
                removedRanges.push([lastOpen, lastOpen + tag.length + afterLast.length]);
            }
        } catch (e) {}
    }

    // 2. Balanced brace JSON tool call parser for nested objects like {"tool":"read_file", "args":{"path":"..."}}
    //    También cubre el JSON suelto {"action":"list_dir","args":{...}} que emiten
    //    algunos modelos: se ejecuta igual y se oculta del texto visible.
    //    Wave 100: `check` es válido SIN path (chequea el proyecto entero), así
    //    que no puede exigir target como las demás tools.
    const NO_TARGET_ACTIONS = ['check'];
    let idx = text.indexOf('{');
    while (idx !== -1) {
        const balanced = extractBalancedJson(text, idx);
        const candidateStr = balanced || repairJsonEnvelope(text, idx);
        if (candidateStr) {
            try {
                let obj = parseToolJson(candidateStr);
                // Wave 130: write_file con JSON roto (comillas sin escapar en content)
                if ((!obj || !obj.tool) && /write_file/.test(candidateStr)) {
                    const rep = repairWriteFileBody(candidateStr);
                    if (rep && rep.path) obj = { tool: 'write_file', path: rep.path, content: rep.content };
                }
                if (obj && typeof obj === 'object' && (obj.tool || obj.action || obj.name)) {
                    const call = normalizeToolCall(obj);
                    const hasTarget = call.path || call.query || call.pattern || call.command;
                    if (call.action && (hasTarget || NO_TARGET_ACTIONS.includes(call.action))) {
                        toolCalls.push(call);
                        removedRanges.push([idx, balanced ? idx + balanced.length : text.length]);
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
    return {
        cleanText,
        toolCalls: uniqueCalls,
        malformed: uniqueCalls.length === 0 && looksLikeMalformedToolCall(text)
    };
}
