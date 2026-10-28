/**
 * Tests del matcher de File Exclusions (src/core/exclusions.ts).
 * Se ejecutan sobre el output compilado: `npm run verify` compila antes.
 */

const test = require('node:test');
const assert = require('node:assert');
const { normalizeRelPath, isExcludedPath, buildExcludeGlob } = require('../out/core/exclusions.js');

const DEFAULTS = ['node_modules', 'out', 'dist', 'build', '.git'];

test('normalizeRelPath: backslashes, ./ y slash final', () => {
    assert.equal(normalizeRelPath('.\\src\\generated\\'), 'src/generated');
    assert.equal(normalizeRelPath('./src/'), 'src');
    assert.equal(normalizeRelPath('src//'), 'src');
});

test('isExcludedPath: directorios por defecto en cualquier nivel', () => {
    assert.equal(isExcludedPath('node_modules/lib/index.js', DEFAULTS), true);
    assert.equal(isExcludedPath('packages/app/node_modules/x.js', DEFAULTS), true);
    assert.equal(isExcludedPath('.git/config', DEFAULTS), true);
    assert.equal(isExcludedPath('src/index.ts', DEFAULTS), false);
});

test('isExcludedPath: glob de archivo (*.log)', () => {
    const patterns = ['*.log'];
    assert.equal(isExcludedPath('debug.log', patterns), true);
    assert.equal(isExcludedPath('logs/app.log', patterns), true);
    assert.equal(isExcludedPath('src/logger.ts', patterns), false);
});

test('isExcludedPath: ruta concreta excluye el directorio y su contenido', () => {
    const patterns = ['src/generated'];
    assert.equal(isExcludedPath('src/generated', patterns), true);
    assert.equal(isExcludedPath('src/generated/api.ts', patterns), true);
    assert.equal(isExcludedPath('src/generatedx/api.ts', patterns), false);
    assert.equal(isExcludedPath('src/index.ts', patterns), false);
});

test('isExcludedPath: glob con **/ en cualquier nivel', () => {
    const patterns = ['**/temp'];
    assert.equal(isExcludedPath('temp/cache.bin', patterns), true);
    assert.equal(isExcludedPath('src/lib/temp/cache.bin', patterns), true);
    assert.equal(isExcludedPath('src/template.ts', patterns), false);
});

test('isExcludedPath: clases de caracteres y ?', () => {
    assert.equal(isExcludedPath('build/file1.tmp', ['file[0-9].tmp']), true);
    assert.equal(isExcludedPath('build/filex.tmp', ['file[0-9].tmp']), false);
    assert.equal(isExcludedPath('src/a1.ts', ['a?.ts']), true);
    assert.equal(isExcludedPath('src/a10.ts', ['a?.ts']), false);
});

test('isExcludedPath: la última coincidencia gana (negación)', () => {
    const patterns = ['*.log', '!keep.log'];
    assert.equal(isExcludedPath('keep.log', patterns), false);
    assert.equal(isExcludedPath('debug.log', patterns), true);
    assert.equal(isExcludedPath('src/generated/keep.ts', ['src/generated', '!src/generated/keep.ts']), false);
});

test('isExcludedPath: sin patrones o ruta vacía no excluye', () => {
    assert.equal(isExcludedPath('src/index.ts', []), false);
    assert.equal(isExcludedPath('', ['node_modules']), false);
});

test('buildExcludeGlob: defaults + directorios simples, ignora globs y rutas', () => {
    const glob = buildExcludeGlob(
        ['node_modules', 'logs', 'src/generated', '*.log', '!keep.log'],
        ['out', 'dist']
    );
    assert.equal(glob, '**/{out,dist,node_modules,logs}/**');
});

test('buildExcludeGlob: negación de un directorio default lo saca del glob', () => {
    assert.equal(buildExcludeGlob(['!out/keep.js'], ['out', 'dist']), '**/{dist}/**');
});

test('buildExcludeGlob: todo negado devuelve cadena vacía', () => {
    assert.equal(buildExcludeGlob(['!out'], ['out']), '');
});
