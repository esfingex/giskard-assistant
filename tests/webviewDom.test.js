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
