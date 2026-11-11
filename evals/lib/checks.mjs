/**
 * Eval harness — deterministic checks (no LLM-as-judge).
 *
 * Every check is a pass/fail predicate with a human-readable detail. If a
 * criterion cannot be evaluated objectively, it does not belong in an eval
 * task. Adding a check here means adding a way to be wrong on purpose.
 */
import { readFileSync, writeFileSync, existsSync, cpSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { applyTextReplacement } = require('../../out/core/textEdits.js');

/** Quita fences ```json ... ``` para parsear JSON emitido por un modelo. */
export function stripFences(text) {
    const m = String(text || '').match(/```(?:json)?\s*([\s\S]*?)```/i);
    return m ? m[1].trim() : String(text || '').trim();
}

/**
 * Extrae payloads de edición del texto del modelo.
 * `core/toolCalls.extractToolCalls` descarta old_text/new_text (el bucle host
 * bloquea escrituras a propósito), así que aquí se replica la semántica del
 * parser del webview (`media/chatTools.js:normalizeToolCall`) para la ruta
 * remota, que es la que sí aplica ediciones.
 */
export function extractEdits(text) {
    const out = [];
    const push = (obj) => {
        if (!obj || typeof obj !== 'object') return;
        const args = obj.args && typeof obj.args === 'object' ? obj.args : obj;
        const action = String(obj.action || obj.tool || args.action || args.tool || '').toLowerCase();
        if (!['edit_file', 'edit', 'str_replace', 'write_file', 'create_file'].includes(action)) return;
        out.push({
            action,
            path: obj.path || args.path,
            oldText: obj.old_text || args.old_text || obj.oldText || args.oldText,
            newText: obj.new_text || args.new_text || obj.newText || args.newText,
            content: obj.content || args.content,
            replaceAll: Boolean(obj.replace_all || args.replace_all || obj.replaceAll || args.replaceAll)
        });
    };

    const tags = /\[TOOL_CALL\]\s*([\s\S]*?)\s*\[\/END_TOOL\]/gi;
    let m;
    while ((m = tags.exec(text)) !== null) {
        try {
            push(JSON.parse(m[1].trim()));
        } catch {
            /* malformed: no cuenta como payload */
        }
    }

    let idx = String(text || '').indexOf('{');
    while (idx !== -1) {
        let depth = 0;
        let end = -1;
        for (let i = idx; i < text.length; i++) {
            if (text[i] === '{') depth++;
            else if (text[i] === '}') {
                depth--;
                if (depth === 0) {
                    end = i;
                    break;
                }
            }
        }
        if (end !== -1) {
            try {
                push(JSON.parse(text.slice(idx, end + 1)));
            } catch {
                /* seguir buscando */
            }
        }
        idx = text.indexOf('{', idx + 1);
    }

    // El JSON dentro de [TOOL_CALL] lo capturan AMBOS pasadas: dedupe por
    // contenido (mismo criterio que media/chatTools.js:toolCallKey).
    const seen = new Set();
    return out.filter((edit) => {
        const key = [edit.action, edit.path, edit.oldText, edit.newText, edit.content].join('|');
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

function copyFixture(fixtureDir, sandboxDir) {
    rmSync(sandboxDir, { recursive: true, force: true });
    cpSync(fixtureDir, sandboxDir, { recursive: true });
}

/** Aplica la edición del modelo sobre una copia del fixture y devuelve el error si no hay payload. */
function applyEdits(text, ctx) {
    const edits = extractEdits(text);
    if (!edits.length) {
        return { ok: false, detail: 'el modelo no emitió payload de edición (edit_file/write_file)' };
    }
    copyFixture(ctx.fixtureDir, ctx.sandboxDir);

    for (const edit of edits) {
        const rel = String(edit.path || '').replace(/^\.\//, '');
        if (!rel || rel.includes('..')) {
            return { ok: false, detail: `ruta inválida en la edición: ${JSON.stringify(edit.path)}` };
        }
        const target = join(ctx.sandboxDir, rel);
        if (!existsSync(target)) {
            return { ok: false, detail: `el archivo editado no existe en el fixture: ${rel}` };
        }
        const content = readFileSync(target, 'utf8');

        if (edit.action === 'write_file' || edit.action === 'create_file') {
            if (typeof edit.content !== 'string') {
                return { ok: false, detail: 'write_file sin content' };
            }
            writeFileSync(target, edit.content);
            continue;
        }

        const result = applyTextReplacement(content, edit.oldText, edit.newText, edit.replaceAll);
        if (!result.ok) {
            return { ok: false, detail: `edit_file rechazado: ${result.error} (${rel})` };
        }
        writeFileSync(target, result.newContent);
    }
    return { ok: true, detail: `${edits.length} edición(es) aplicada(s)` };
}

function textChecks(spec, text) {
    const lower = String(text || '').toLowerCase();
    const details = [];
    let ok = true;

    for (const value of spec.contains || []) {
        const hit = lower.includes(String(value).toLowerCase());
        if (!hit) ok = false;
        details.push(`${hit ? 'ok' : 'FALTA'} contiene "${value}"`);
    }
    for (const value of spec.absent || []) {
        const hit = lower.includes(String(value).toLowerCase());
        if (hit) ok = false;
        details.push(`${hit ? 'PROHIBIDO presente' : 'ok'} no contiene "${value}"`);
    }
    for (const group of spec.anyOf || []) {
        const hit = group.some((v) => lower.includes(String(v).toLowerCase()));
        if (!hit) ok = false;
        details.push(`${hit ? 'ok' : 'FALTA'} alguna de [${group.join(' | ')}]`);
    }
    if (spec.regex) {
        const rx = new RegExp(spec.regex, 'i');
        const hit = rx.test(String(text || ''));
        if (!hit) ok = false;
        details.push(`${hit ? 'ok' : 'FALTA'} regex /${spec.regex}/`);
    }
    return { kind: 'text', ok, detail: details.join('; ') };
}

function jsonCheck(spec, text) {
    let parsed;
    try {
        parsed = JSON.parse(stripFences(text));
    } catch (err) {
        return { kind: 'json', ok: false, detail: `JSON inválido: ${err.message}` };
    }
    const details = [];
    let ok = true;
    for (const [key, type] of Object.entries(spec.required || {})) {
        const value = parsed[key];
        const actual = Array.isArray(value) ? 'array' : typeof value;
        const good = actual === type;
        if (!good) ok = false;
        details.push(`${good ? 'ok' : 'FALTA'} ${key}: ${type} (recibido ${actual})`);
    }
    for (const [key, expected] of Object.entries(spec.equals || {})) {
        const good = parsed[key] === expected;
        if (!good) ok = false;
        details.push(`${good ? 'ok' : 'DISTINTO'} ${key} === ${JSON.stringify(expected)} (recibido ${JSON.stringify(parsed[key])})`);
    }
    return { kind: 'json', ok, detail: details.join('; ') };
}

function editCheck(spec, text, ctx) {
    const applied = applyEdits(text, ctx);
    if (!applied.ok) return { kind: 'edit', ok: false, detail: applied.detail };

    const target = join(ctx.sandboxDir, spec.file || '');
    if (!existsSync(target)) {
        return { kind: 'edit', ok: false, detail: `no existe ${spec.file} tras la edición` };
    }
    const result = readFileSync(target, 'utf8');
    const details = [];
    let ok = true;

    for (const value of spec.contains || []) {
        const hit = result.includes(value);
        if (!hit) ok = false;
        details.push(`${hit ? 'ok' : 'FALTA'} archivo contiene ${JSON.stringify(value)}`);
    }
    for (const value of spec.absent || []) {
        const hit = result.includes(value);
        if (hit) ok = false;
        details.push(`${hit ? 'SIGUE presente' : 'ok'} archivo sin ${JSON.stringify(value)}`);
    }
    if (spec.run) {
        const run = spawnSync(spec.run, {
            cwd: ctx.sandboxDir,
            shell: true,
            encoding: 'utf8',
            timeout: 30000
        });
        const good = run.status === 0;
        if (!good) ok = false;
        details.push(
            `${good ? 'ok' : 'FALLA'} "${spec.run}" (exit ${run.status})` +
                (good ? '' : `: ${(run.stderr || run.stdout || '').trim().slice(0, 200)}`)
        );
    }
    return { kind: 'edit', ok, detail: details.join('; ') };
}

function toolsCheck(spec, run) {
    const calls = (run.toolRuns || []).map((r) => String(r.call.action || '').toLowerCase());
    const allowed = (spec.actions || []).map((a) => a.toLowerCase());
    const used = calls.filter((a) => (allowed.length ? allowed.includes(a) : true));
    const ok = used.length >= (spec.min ?? 1);
    return {
        kind: 'tools',
        ok,
        detail: `${ok ? 'ok' : 'FALTA'} tools usadas: [${calls.join(', ')}] (mín ${spec.min ?? 1})`
    };
}

/** Evalúa todos los checks de una tarea. Devuelve pass global + detalle por check. */
export function evaluate(task, run, ctx) {
    const checks = [];
    for (const spec of task.checks || []) {
        if (spec.kind === 'edit') checks.push(editCheck(spec, run.text, ctx));
        else if (spec.kind === 'json') checks.push(jsonCheck(spec, run.text));
        else if (spec.kind === 'tools') checks.push(toolsCheck(spec, run));
        else checks.push(textChecks(spec, run.text));
    }
    const pass = checks.length > 0 && checks.every((c) => c.ok);
    return { pass, checks };
}
