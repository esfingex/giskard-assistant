/**
 * Eval harness — read-only tool executor jailed to a fixture root.
 *
 * Mirrors the semantics of `adapters/toolHandlers.executeReadOnlyTool`
 * (read_file / list_dir / search / glob) but without vscode: the harness must
 * be able to run in CI. Every path is resolved and rejected if it escapes the
 * fixture root, so a model cannot read the repo or the home directory.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve, sep, relative } from 'node:path';

const MAX_READ = 20000;

function inside(root, target) {
    const r = resolve(root);
    const t = resolve(target);
    return t === r || t.startsWith(r + sep);
}

function safePath(root, raw) {
    if (typeof raw !== 'string' || !raw.trim()) return null;
    const clean = raw.replace(/^[/\\]+/, '');
    const full = resolve(root, clean);
    return inside(root, full) ? full : null;
}

export function createToolExecutor(root) {
    const executor = async (call) => {
        const action = String(call.action || '').toLowerCase();
        try {
            if (action === 'read_file') {
                const full = safePath(root, call.path);
                if (!full) return { ok: false, output: 'ruta fuera del fixture o inválida' };
                const text = readFileSync(full, 'utf8');
                return {
                    ok: true,
                    output: text.length > MAX_READ ? text.slice(0, MAX_READ) + '\n…[truncado]' : text
                };
            }

            if (action === 'list_dir') {
                const full = safePath(root, call.path || '.');
                if (!full) return { ok: false, output: 'ruta fuera del fixture o inválida' };
                const entries = readdirSync(full).map((name) => {
                    const st = statSync(join(full, name));
                    return st.isDirectory() ? `${name}/` : name;
                });
                return { ok: true, output: entries.join('\n') || '(vacío)' };
            }

            if (action === 'search') {
                const needle = String(call.query || '');
                if (!needle) return { ok: false, output: 'query vacía' };
                const hits = [];
                const walk = (dir) => {
                    for (const name of readdirSync(dir)) {
                        const full = join(dir, name);
                        if (statSync(full).isDirectory()) walk(full);
                        else {
                            const text = readFileSync(full, 'utf8');
                            text.split('\n').forEach((line, i) => {
                                if (line.includes(needle)) {
                                    hits.push(`${relative(root, full)}:${i + 1}: ${line.trim()}`);
                                }
                            });
                        }
                    }
                };
                walk(resolve(root));
                return { ok: true, output: hits.slice(0, 40).join('\n') || '(sin resultados)' };
            }

            if (action === 'glob') {
                const pattern = String(call.pattern || '');
                const rx = new RegExp(
                    '^' +
                        pattern
                            .replace(/[.+^${}()|[\]\\]/g, '\\$&')
                            .replace(/\*\*/g, '§')
                            .replace(/\*/g, '[^/]*')
                            .replace(/§/g, '.*') +
                        '$'
                );
                const out = [];
                const walk = (dir) => {
                    for (const name of readdirSync(dir)) {
                        const full = join(dir, name);
                        if (statSync(full).isDirectory()) walk(full);
                        else {
                            const rel = relative(root, full).split(sep).join('/');
                            if (rx.test(rel)) out.push(rel);
                        }
                    }
                };
                walk(resolve(root));
                return { ok: true, output: out.slice(0, 40).join('\n') || '(sin resultados)' };
            }

            return { ok: false, output: `acción no permitida en el arnés: ${action}` };
        } catch (err) {
            return { ok: false, output: `error: ${err && err.message ? err.message : String(err)}` };
        }
    };
    return executor;
}
