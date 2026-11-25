/**
 * Wave 071 — el chat abierto como pestaña de editor no podía enviar prompts.
 *
 * `handlePrompt` arranca con `host.getView()`; un WebviewPanel sólo tiene
 * `_panel`, así que el prompt moría sin request y sin error ("Pensando..."
 * eterno). Los adapters sólo usan `view.webview`, así que el provider expone
 * una vista efectiva que envuelve el panel.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const provider = fs.readFileSync(path.join(root, 'src/adapters/chatWebview.ts'), 'utf8');
const helper = fs.readFileSync(path.join(root, 'src/adapters/webviewTarget.ts'), 'utf8');
const pkg = require(path.join(root, 'package.json'));

test('wave 071: la vista efectiva cae al panel cuando no hay sidebar', () => {
    assert.match(provider, /private get _effectiveView\(\)/);
    assert.match(provider, /effectiveWebviewView\(this\._view, this\._panel\)/);
    assert.match(helper, /if \(view\) return view;/);
    assert.match(
        helper,
        /return \{ webview: panel\.webview \} as unknown as vscode\.WebviewView;/,
        'sin panel queda undefined; con panel se envuelve su webview'
    );
});

test('wave 071: el host del prompt usa la vista efectiva, no `_view`', () => {
    const hostBlock = provider.slice(provider.indexOf('private _promptHost()'));
    assert.match(hostBlock, /getView: \(\) => this\._effectiveView,/);
});

test('wave 071: el comando del chat en pestaña está declarado en la paleta', () => {
    const commands = pkg.contributes.commands.map((c) => c.command);
    assert.ok(
        commands.includes('giskard-assistant.openChatTab'),
        'sin declararlo no aparece en la Command Palette'
    );
});
