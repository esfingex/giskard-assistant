/**
 * Drift guard del DOM del webview: los controles que el JS cablea deben
 * existir en el HTML que genera `htmlShell.ts`.
 *
 * Regresión: el botón `clear-ctx-btn` desapareció del header y el listener
 * de `chatView.js` quedó huérfano (`getElementById` → null), así que limpiar
 * el contexto dejó de ser posible desde la UI.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const htmlShell = fs.readFileSync(path.join(root, 'src/adapters/htmlShell.ts'), 'utf8');
const chatState = fs.readFileSync(path.join(root, 'media/chatState.js'), 'utf8');
const chatView = fs.readFileSync(path.join(root, 'media/chatView.js'), 'utf8');

test('clear-ctx-btn existe en el HTML y está cableado al mensaje clearContext', () => {
    assert.match(htmlShell, /id="clear-ctx-btn"/);
    assert.match(chatState, /getElementById\('clear-ctx-btn'\)/);
    assert.match(chatView, /clearCtxBtn\.addEventListener\('click'/);
    assert.match(chatView, /type:\s*'clearContext'/);
});

test('wave 039: jump-to-bottom existe y chatView.js lo cablea al scroll', () => {
    assert.match(htmlShell, /id="jump-to-bottom"/, 'el botón flotante existe en el HTML');
    assert.match(htmlShell, /\.jump-to-bottom\.visible/, 'estilo visible para el estado scrolleado');
    assert.match(chatView, /getElementById\('jump-to-bottom'\)/, 'chatView lo busca');
    assert.match(chatView, /addEventListener\('scroll'/, 'escucha el scroll de #messages');
    assert.match(chatView, /top:\s*messagesEl\.scrollHeight/, 'el clic lleva al final');
});

test('wave 065: la tuerca de permisos existe y está cableada', () => {
    const perms = fs.readFileSync(path.join(root, 'media', 'chatPermissions.js'), 'utf8');
    const router = fs.readFileSync(path.join(root, 'media', 'chatRouter.js'), 'utf8');
    assert.match(htmlShell, /id="perm-settings-btn"/);
    assert.match(htmlShell, /id="perm-panel"/);
    assert.match(htmlShell, /id="perm-tool-mode"/);
    assert.match(htmlShell, /id="perm-sandbox"/);
    assert.match(htmlShell, /id="perm-roots"/);
    assert.match(htmlShell, /id="perm-status"/);
    assert.match(perms, /type: 'getPermissionSettings'/);
    assert.match(perms, /type: 'savePermissionSettings'/);
    assert.match(perms, /applyPermissionSettings/);
    assert.match(perms, /applyPermissionError/);
    assert.match(perms, /message\.saved/);
    assert.match(perms, /Guardando/);
    assert.match(perms, /Guardado/);
    assert.match(router, /case 'permissionSettings'/);
    assert.match(router, /applyPermissionError/);
});

test('wave 100: el router entrega toolCheckResult a los handlers de tools', () => {
    // Regresión real (fix-broken-test): el host corría el chequeo y posteaba
    // toolCheckResult, pero el router no lo enrutaba → el resultado se perdía
    // y la cola de tools quedaba pegada ("Chequeando el proyecto..." eterno).
    const router = fs.readFileSync(path.join(root, 'media', 'chatRouter.js'), 'utf8');
    assert.match(router, /case 'toolCheckResult':/);
    const checkBlock = router.slice(router.indexOf("case 'toolGlobResult':"));
    assert.match(checkBlock.slice(0, 400), /handleToolResultMessage\(message\)/);
    assert.match(htmlShell, /'chatCheck\.js'/);
});

test('wave 108: las tarjetas de aprobación no se persisten ni se restauran', () => {
    // Regresión: una tarjeta restaurada no tiene handler → botón "Aprobar"
    // muerto. El harness lo clickeó 38 veces creyendo que aprobaba.
    const messages = fs.readFileSync(path.join(root, 'media/chatMessages.js'), 'utf8');
    assert.match(messages, /function stripApprovalCards/);
    assert.match(messages, /Aprobación requerida/);
    assert.match(messages, /messagesHtml: stripApprovalCards\(t\.messagesHtml \|\| ''\)/);
    assert.match(messages, /messagesHtml: stripApprovalCards\(String\(t\.messagesHtml\)\)/);
});
