// Regresión: "Aprobar y ejecutar" no hacía nada visible.
// El click solo enviaba approvePlan y borraba la tarjeta; el host reutilizaba
// la respuesta anterior (que contenía el plan) y el stream no arrancaba en una
// burbuja nueva. Aquí se verifica que el click crea la ejecución y da feedback.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const posted = [];

function makeElement(tag) {
    return {
        tagName: String(tag || 'div').toUpperCase(),
        className: '',
        style: {},
        children: [],
        listeners: {},
        attributes: {},
        innerHTML: '',
        textContent: '',
        value: '',
        disabled: false,
        removed: false,
        scrollTop: 0,
        scrollHeight: 100,
        appendChild(child) {
            this.children.push(child);
            return child;
        },
        setAttribute(key, value) {
            this.attributes[key] = value;
        },
        getAttribute(key) {
            return this.attributes[key];
        },
        addEventListener(type, fn) {
            this.listeners[type] = fn;
        },
        querySelector() {
            return null;
        },
        querySelectorAll() {
            return [];
        },
        remove() {
            this.removed = true;
        }
    };
}

const approveBtn = makeElement('button');
const discardBtn = makeElement('button');
const created = [];
const messagesDiv = makeElement('div');
const sendBtn = makeElement('button');
const stopBtn = makeElement('button');
const promptInput = makeElement('textarea');
const elements = {
    messages: messagesDiv,
    'send-btn': sendBtn,
    'stop-btn': stopBtn,
    prompt: promptInput
};

const documentStub = {
    createElement(tag) {
        const el = makeElement(tag);
        el.querySelector = (selector) => {
            if (selector === '#plan-approve-btn') return approveBtn;
            if (selector === '#plan-discard-btn') return discardBtn;
            return null;
        };
        created.push(el);
        return el;
    },
    addEventListener() {},
    getElementById(id) {
        return elements[id] || null;
    }
};

const sandbox = {
    acquireVsCodeApi: () => ({ postMessage: (msg) => posted.push(msg) }),
    console,
    document: documentStub,
    window: { addEventListener() {} },
    setTimeout
};
vm.createContext(sandbox);
for (const file of [
    'chatUtils.js',
    'chatState.js',
    'chatToolFollowUp.js',
    'chatMessages.js',
    'chatView.js'
]) {
    vm.runInContext(fs.readFileSync(path.join(root, 'media', file), 'utf8'), sandbox);
}

test('showPlanCard: aprobar crea una generación nueva y envía approvePlan', () => {
    posted.length = 0;
    created.length = 0;
    approveBtn.disabled = false;
    approveBtn.listeners = {};
    discardBtn.disabled = false;
    discardBtn.listeners = {};
    messagesDiv.children.length = 0;
    sendBtn.style.display = '';
    stopBtn.style.display = '';

    sandbox.showPlanCard('Paso 1: leer el proyecto', 'modelo-x', 'tab-1');
    const card = created[0];
    assert.ok(card, 'debe crear la tarjeta del plan');
    assert.ok(card.innerHTML.includes('Paso 1: leer el proyecto'));
    assert.match(card.className, /giskard-card/);
    assert.doesNotMatch(card.innerHTML, /#16a34a|✅|❌/, 'sin botones neón ni emojis');

    assert.equal(typeof approveBtn.listeners.click, 'function');
    approveBtn.listeners.click();

    assert.equal(posted.length, 1);
    assert.equal(posted[0].type, 'approvePlan');
    assert.equal(posted[0].plan, 'Paso 1: leer el proyecto');
    assert.equal(posted[0].model, 'modelo-x');
    assert.equal(posted[0].tabId, 'tab-1');

    const bubble = messagesDiv.children[messagesDiv.children.length - 1];
    assert.ok(bubble, 'debe abrir una burbuja de ejecución inmediata');
    assert.match(bubble.className, /msg bot/);
    assert.equal(bubble.getAttribute('data-streaming'), 'true');
    assert.equal(bubble.textContent, 'Ejecutando plan…');
    assert.equal(sendBtn.style.display, 'none');
    assert.equal(stopBtn.style.display, 'inline-block');
    assert.equal(approveBtn.disabled, true, 'el botón queda deshabilitado tras aprobar');
    assert.equal(card.removed, true, 'la tarjeta se reemplaza por la burbuja de ejecución');

    const tab = vm.runInContext('_subTabs[0]', sandbox);
    assert.equal(tab.isGenerating, true);
    assert.equal(tab.rawText, '', 'no debe arrastrar la respuesta que contenía el plan');
});

test('showPlanCard: descartar no envía approvePlan ni inicia ejecución', () => {
    posted.length = 0;
    messagesDiv.children.length = 0;

    sandbox.showPlanCard('Paso único', 'modelo-x', 'tab-1');
    discardBtn.listeners.click();

    assert.equal(posted.length, 0);
    assert.equal(
        messagesDiv.children.some((el) => el.getAttribute('data-streaming') === 'true'),
        false,
        'descartar no debe abrir burbuja de ejecución'
    );
});
