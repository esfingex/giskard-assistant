/**
 * Wave 076 — la barra no bajaba mientras el modelo escribía.
 *
 * Dos causas:
 *  1. `streamToken` scrolleaba ANTES de pintar el token: el `scrollHeight`
 *     era el viejo, así que quedaba un mensaje atrás.
 *  2. Sólo scrolleaba si estabas a menos de 60px del fondo; cualquier
 *     re-render (tarjetas, pills) te dejaba fuera de ese margen.
 *
 * Ahora el scroll va después del render y se sigue un flag con histéresis:
 * subir a leer lo desactiva, volver al fondo lo reactiva.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const messages = { scrollTop: 0, scrollHeight: 1200, clientHeight: 400 };
const el = () => ({
    style: {},
    classList: { add() {}, remove() {}, toggle() {} },
    appendChild() {},
    querySelector: () => null,
    removeAttribute() {},
    setAttribute() {},
    hasAttribute: () => true,
    children: []
});
const sandbox = {
    console,
    acquireVsCodeApi: () => ({ postMessage() {} }),
    document: {
        getElementById: (id) => (id === 'messages' ? messages : null),
        createElement: el,
        body: { contains: () => true },
        addEventListener() {},
        documentElement: { style: { setProperty() {} } }
    },
    window: { addEventListener() {} },
    setTimeout: (fn) => {
        fn();
        return 0;
    },
    clearTimeout() {},
    _toolContextTokens: 16000,
    _turnToolResults: [],
    _subTabs: [],
    _activeTabId: 'tab-1'
};
vm.createContext(sandbox);
for (const file of ['chatUtils.js', 'chatState.js', 'chatToolFollowUp.js', 'chatMessages.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'media', file), 'utf8'), sandbox);
}
// aislado del render real de markdown
vm.runInContext('updateBotMessageDisplay = function () {};', sandbox);

test('wave 076: con el usuario abajo, el stream baja la barra al fondo', () => {
    messages.scrollTop = 0;
    vm.runInContext('_autoFollowStream = true;', sandbox);
    const div = { hasAttribute: () => true, isConnected: true };
    vm.runInContext('scheduleStreamRender(__div, "texto", "m")', Object.assign(sandbox, { __div: div }));
    assert.equal(messages.scrollTop, messages.scrollHeight);
});

test('wave 076: si el usuario subió a leer, no se le mueve la vista', () => {
    messages.scrollTop = 100;
    vm.runInContext('_autoFollowStream = false;', sandbox);
    const div = { hasAttribute: () => true, isConnected: true };
    vm.runInContext('scheduleStreamRender(__div, "texto", "m")', Object.assign(sandbox, { __div: div }));
    assert.equal(messages.scrollTop, 100, 'no debe saltar mientras lee');
});

test('wave 076: el scroll ocurre después de pintar, no antes', () => {
    const src = fs.readFileSync(path.join(root, 'media/chatMessages.js'), 'utf8');
    const render = src.slice(src.indexOf('function scheduleStreamRender'));
    const updateAt = render.indexOf('updateBotMessageDisplay(pending.div');
    const scrollAt = render.indexOf('followStreamScroll()');
    assert.ok(updateAt > -1 && scrollAt > updateAt, 'primero render, después scroll');
    assert.match(src, /function followStreamScroll\(\)/);
    assert.match(
        fs.readFileSync(path.join(root, 'media/chatView.js'), 'utf8'),
        /distance < 40\) _autoFollowStream = true/
    );
});
