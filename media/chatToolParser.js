/**
 * Giskard Assistant — Webview: parser de tool calls (wave 068)
 * Extraído de chatTools.js para mantener el archivo bajo 500 líneas.
 * Tolera tags sin cierre (respuestas cortadas por finish_reason=length) y
 * JSON con llaves dentro de strings.
 */

function normalizeToolCall(call) {
    if (!call || typeof call !== 'object') return { action: '' };
    var rawArgs = call.args;
    var args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : call;
    var action = call.action || call.tool || args.action || args.tool || '';
    return {
        action: String(action).trim(),
        path: call.path || args.path || (typeof rawArgs === 'string' ? rawArgs : undefined),
        query: call.query || args.query,
        pattern: call.pattern || args.pattern,
        command: call.command || args.command,
        args: Array.isArray(rawArgs) ? rawArgs : Array.isArray(args.args) ? args.args : undefined,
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

    // 1b. Wave 068: tag SIN cierre. NIM/otros cortan la respuesta por
    // finish_reason=length y dejan `<tool_call>{...}` sin `</tool_call>`.
    // Tomamos el JSON balanceado (ignorando llaves dentro de strings).
    for (const tag of ['<tool_call>', '[TOOL_CALL]']) {
        const open = text.lastIndexOf(tag);
        if (open < 0) continue;
        const close = tag === '<tool_call>' ? '</tool_call>' : '[/END_TOOL]';
        if (text.indexOf(close, open) !== -1) continue;
        const after = text.slice(open + tag.length);
        const brace = after.indexOf('{');
        if (brace < 0) continue;
        let jsonText = extractBalancedJson(after, brace);
        const repaired = !jsonText;
        if (!jsonText) jsonText = repairJsonEnvelope(after, brace);
        if (!jsonText) continue;
        try {
            const call = normalizeToolCall(JSON.parse(jsonText));
            if (call.action) {
                toolCalls.push(call);
                removedRanges.push([
                    open,
                    repaired ? open + tag.length + after.length : open + tag.length + brace + jsonText.length
                ]);
            }
        } catch (e) {}
    }

    // 2. Balanced brace JSON tool call parser for nested objects like {"tool":"read_file", "args":{"path":"..."}}
    //    También cubre el JSON suelto {"action":"list_dir","args":{...}} que emiten
    //    algunos modelos: se ejecuta igual y se oculta del texto visible.
    let idx = text.indexOf('{');
    while (idx !== -1) {
        const balanced = extractBalancedJson(text, idx);
        const candidateStr = balanced || repairJsonEnvelope(text, idx);
        if (candidateStr) {
            try {
                const obj = JSON.parse(candidateStr);
                if (obj && typeof obj === 'object' && (obj.tool || obj.action)) {
                    const call = normalizeToolCall(obj);
                    if (call.action && (call.path || call.query || call.pattern || call.command)) {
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
    return { cleanText, toolCalls: uniqueCalls };
}
