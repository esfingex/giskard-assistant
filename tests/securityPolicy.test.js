/**
 * Wave 044 — drift guards de la política de seguridad en webviews/settings.
 * No reemplazan tests de comportamiento; evitan que un refactor silencioso
 * vuelva a abrir los límites que esta wave cerró.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('chat webview: connect-src cerrado (el webview no hace red)', () => {
    const html = read('src/adapters/htmlShell.ts');
    assert.match(html, /connect-src 'none'/);
    assert.doesNotMatch(html, /connect-src \*/);
    // El webview no debe empezar a hacer fetch sin revisar el CSP.
    for (const file of fs.readdirSync(path.join(root, 'media'))) {
        if (!file.endsWith('.js')) continue;
        const code = read(path.join('media', file));
        assert.doesNotMatch(code, /\b(fetch|XMLHttpRequest|WebSocket|EventSource)\s*\(/, file);
    }
});

test('model settings: CSP con nonce y opciones escapadas', () => {
    const src = read('src/adapters/modelSettingsWebview.ts');
    assert.match(src, /Content-Security-Policy/);
    assert.match(src, /script-src 'nonce-\$\{nonce\}'/);
    assert.match(src, /<script nonce="\$\{nonce\}">/);
    assert.match(src, /escapeHtml\(val\)/);
    assert.match(src, /escapeHtml\(text\)/);
});

test('settings críticas: scope machine + restrictedConfigurations', () => {
    const pkg = JSON.parse(read('package.json'));
    const props = pkg.contributes.configuration.properties;
    for (const key of [
        'giskard-assistant.connectorUrl',
        'giskard-assistant.clientToken',
        'giskard-assistant.toolPermissions',
        'giskard-assistant.workspaceSandbox',
        'giskard-assistant.inlineCompletionAllowRemote'
    ]) {
        assert.equal(props[key].scope, 'machine', `${key} debe ser machine-scoped`);
    }
    const untrusted = pkg.capabilities.untrustedWorkspaces;
    assert.equal(untrusted.supported, 'limited');
    assert.ok(
        untrusted.restrictedConfigurations.includes('giskard-assistant.toolPermissions'),
        'toolPermissions debe estar restringida en untrusted'
    );
});

test('openDiff: no crea rutas fuera del workspace y respeta Workspace Trust', () => {
    const src = read('src/adapters/diffHandlers.ts');
    assert.match(src, /isTrusted/);
    assert.match(src, /canWriteWorkspacePath\(filePath\)/);
    assert.doesNotMatch(src, /cleanRel/);
    assert.doesNotMatch(src, /Uri\.joinPath\(folders\[0\]\.uri, cleanRel\)/);
});

test('tools de efecto: Workspace Trust y secretos se validan en el host', () => {
    const src = read('src/adapters/toolHandlers.ts');
    assert.match(src, /handleToolWriteFile[\s\S]*?isTrusted/);
    assert.match(src, /handleToolEditFile[\s\S]*?isTrusted/);
    // Wave 128: handleToolExec se movió a su propia célula (gate de 500 líneas)
    assert.match(read('src/adapters/toolExec.ts'), /handleToolExec[\s\S]*?isTrusted/);
    assert.match(src, /isSensitivePath/);
    assert.match(src, /canWriteWorkspacePath/);
});

test('reglas de proyecto: realpath + política antes de leer (wave 052)', () => {
    const src = read('src/adapters/agentLoopProject.ts');
    // Sin realpath, un AGENTS.md symlink a ~/.ssh viajaba al modelo remoto.
    assert.match(src, /root\.scheme !== 'file'/);
    assert.match(src, /realpath\(root\.fsPath\)/);
    assert.match(src, /realpath\(uri\.fsPath\)/);
    assert.match(src, /isAllowedProjectRulePath\(rootReal, real\)/);
});

test('artefactos: bloqueo por segmento, no por substring (wave 052)', () => {
    const src = read('src/adapters/toolWorkspace.ts');
    assert.match(src, /isBlockedWorkspacePath\(cleanPath\)/);
    assert.doesNotMatch(src, /includes\('out\/'\)/);
});
