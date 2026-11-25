/**
 * Política pura del gate de tamaño (wave 060).
 *
 * Un archivo > WARN es deuda conocida si está en el baseline; el baseline es
 * un ratchet: si el archivo crece una línea, falla. Un archivo nuevo > WARN
 * también falla. `stale` reporta entradas del baseline que ya no aplican.
 */

export const WARN = 500;
export const ALERT = 1000;

function key(file) {
    return String(file || '')
        .split('\\')
        .join('/');
}

export function evaluateFileSizes(rows, baseline = {}) {
    const list = Array.isArray(rows) ? rows : [];
    const base = baseline && typeof baseline === 'object' ? baseline : {};
    const overWarn = [];
    const overAlert = [];
    const violations = [];

    for (const row of list) {
        const file = key(row.file);
        const lines = Number(row.lines) || 0;
        if (lines > ALERT) overAlert.push({ file, lines });
        else if (lines > WARN) overWarn.push({ file, lines });

        if (lines <= WARN) continue;
        const allowed = base[file];
        if (typeof allowed !== 'number') {
            violations.push({ file, lines, reason: 'sin baseline' });
        } else if (lines > allowed) {
            violations.push({ file, lines, baseline: allowed, reason: 'creció' });
        }
    }

    const present = new Set(list.map((row) => key(row.file)));
    const stale = Object.keys(base).filter((file) => {
        if (!present.has(key(file))) return true;
        const row = list.find((item) => key(item.file) === key(file));
        return !row || Number(row.lines) <= WARN;
    });

    return { overWarn, overAlert, violations, stale };
}
