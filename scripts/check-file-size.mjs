#!/usr/bin/env node
/**
 * Gate de tamaño de archivo (wave 060).
 *
 * Regla del proyecto: ≤500 líneas por archivo. Los 8 archivos que ya estaban
 * por encima quedan grandfatherizados en `file-size-baseline.json`; el gate
 * es un RATCHET: un archivo baselined no puede crecer ni una línea, y
 * cualquier archivo nuevo >500 falla. `--strict` es el modo de CI.
 *
 * Uso:
 *   node scripts/check-file-size.mjs            # informe, exit 0
 *   node scripts/check-file-size.mjs --strict   # gate, exit 1 si viola
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALERT, WARN, evaluateFileSizes } from './fileSizePolicy.mjs';

const ROOT = process.cwd();
const HERE = dirname(fileURLToPath(import.meta.url));
const strict = process.argv.includes('--strict');

function walk(dir, acc = []) {
    for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
        const rel = join(dir, entry.name);
        if (entry.isDirectory()) {
            if (entry.name === 'node_modules' || entry.name === 'out') continue;
            walk(rel, acc);
        } else if (/\.(ts|js)$/.test(entry.name)) {
            acc.push(rel);
        }
    }
    return acc;
}

function countLines(file) {
    const text = readFileSync(join(ROOT, file), 'utf8');
    if (!text) return 0;
    const lines = text.split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    return lines.length;
}

function loadBaseline() {
    try {
        return JSON.parse(readFileSync(join(HERE, 'file-size-baseline.json'), 'utf8'));
    } catch {
        return {};
    }
}

const rows = [...walk('src'), ...walk('media')]
    .map((file) => ({ file: file.split('\\').join('/'), lines: countLines(file) }))
    .sort((a, b) => b.lines - a.lines);

const total = rows.reduce((sum, row) => sum + row.lines, 0);
console.log(`📏 Tamaño de archivos (regla del proyecto: ≤${WARN} líneas)`);
console.log(`   ${rows.length} archivos · ${total.toLocaleString('es')} líneas`);

for (const row of rows.slice(0, 5)) {
    console.log(`   ${String(row.lines).padStart(4)}  ${relative(ROOT, row.file)}`);
}

const result = evaluateFileSizes(rows, loadBaseline());

if (result.overWarn.length > 0) {
    console.log(`\n⚠️  ${result.overWarn.length} archivo(s) entre ${WARN} y ${ALERT} líneas:`);
    for (const row of result.overWarn) {
        console.log(`   ${String(row.lines).padStart(4)}  ${row.file}`);
    }
}
if (result.overAlert.length > 0) {
    console.log(`\n⛔ ${result.overAlert.length} archivo(s) por encima de ${ALERT} líneas:`);
    for (const row of result.overAlert) {
        console.log(`   ${String(row.lines).padStart(4)}  ${row.file}`);
    }
}

if (result.violations.length > 0) {
    console.log(`\n❌ ${result.violations.length} violación(es) del ratchet:`);
    for (const v of result.violations) {
        const detail =
            v.reason === 'creció'
                ? `creció de ${v.baseline} a ${v.lines}`
                : 'sin baseline (archivo nuevo >500)';
        console.log(`   ${v.file} — ${detail}`);
    }
    console.log('\n💡 Dividí el archivo o actualizá el baseline SOLO con justificación.');
}

if (result.stale.length > 0) {
    console.log(`\nℹ️  baseline stale (ya no supera ${WARN} o no existe):`);
    console.log(`   ${result.stale.join(', ')}`);
}

if (result.overWarn.length === 0 && result.overAlert.length === 0) {
    console.log('\n✓ Ningún archivo supera el umbral de aviso.');
}

process.exit(strict && result.violations.length > 0 ? 1 : 0);
