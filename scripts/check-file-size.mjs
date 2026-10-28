#!/usr/bin/env node
/**
 * Aviso de tamaño de archivo — no bloquea el build.
 *
 * Regla del proyecto: ≤500 líneas por archivo (más es monolítico y se divide
 * por waves). Este script solo AVISA; `--strict` lo convierte en fallo para CI.
 *
 * Uso:
 *   node scripts/check-file-size.mjs
 *   node scripts/check-file-size.mjs --strict
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = process.cwd();
const WARN = 500;
const ALERT = 1000;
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

const files = [...walk('src'), ...walk('media')];
const rows = files
    .map((file) => ({ file, lines: countLines(file) }))
    .sort((a, b) => b.lines - a.lines);

const total = rows.reduce((sum, row) => sum + row.lines, 0);
console.log('📏 Tamaño de archivos (regla del proyecto: ≤500 líneas)');
console.log(`   ${rows.length} archivos · ${total.toLocaleString('es')} líneas`);

const top = rows.slice(0, 5);
for (const row of top) {
    console.log(`   ${String(row.lines).padStart(4)}  ${relative(ROOT, row.file)}`);
}

const overWarn = rows.filter((row) => row.lines > WARN && row.lines <= ALERT);
const overAlert = rows.filter((row) => row.lines > ALERT);

if (overWarn.length > 0) {
    console.log(`\n⚠️  ${overWarn.length} archivo(s) por encima de ${WARN} líneas:`);
    for (const row of overWarn) {
        console.log(`   ${String(row.lines).padStart(4)}  ${relative(ROOT, row.file)}`);
    }
}
if (overAlert.length > 0) {
    console.log(`\n⛔ ${overAlert.length} archivo(s) por encima de ${ALERT} líneas (monolito):`);
    for (const row of overAlert) {
        console.log(`   ${String(row.lines).padStart(4)}  ${relative(ROOT, row.file)}`);
    }
}
if (overWarn.length === 0 && overAlert.length === 0) {
    console.log('\n✓ Ningún archivo supera el umbral de aviso.');
}

// Nunca falla salvo que se pida explícitamente en CI.
process.exit(strict && (overWarn.length > 0 || overAlert.length > 0) ? 1 : 0);
