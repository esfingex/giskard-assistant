/**
 * Wave 078 — Workspace Trust bloqueaba las escrituras en silencio.
 *
 * En la ventana real: tarjeta → APROBADA → ningún archivo y ningún log. La
 * causa era `if (!vscode.workspace.isTrusted) { postMessage(error); return; }`
 * sin `appendAppLog`, y la tuerca no avisaba que en Restricted Mode todo queda
 * forzado a los valores seguros.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

test('wave 078: el bloqueo por trust deja rastro en el log', () => {
    const handlers = read('src/adapters/toolHandlers.ts');
    const block = handlers.slice(
        handlers.indexOf('if (!vscode.workspace.isTrusted)'),
        handlers.indexOf('if (!vscode.workspace.isTrusted)') + 900
    );
    assert.match(block, /appendAppLog\(`write_file BLOQUEADO: workspace no confiable/);
    assert.match(block, /Manage Workspace Trust/);
});

test('wave 078: la tuerca recibe el estado de trust del host', () => {
    assert.match(
        read('src/adapters/permissionSettingsHandlers.ts'),
        /trusted: vscode\.workspace\.isTrusted/
    );
    assert.match(read('src/core/webviewContract.ts'), /trusted\?: boolean/);
});

test('wave 078: la tuerca avisa y ofrece habilitar el workspace', () => {
    const html = read('src/adapters/htmlShell.ts');
    assert.match(html, /id="perm-trust-warning"/);
    assert.match(html, /id="perm-trust"/);
    const js = read('media/chatPermissions.js');
    assert.match(js, /_permTrusted = message\.trusted !== false/);
    assert.match(js, /type: 'requestWorkspaceTrust'/);
    assert.match(read('src/adapters/messageRouter.ts'), /case 'requestWorkspaceTrust'/);
});
