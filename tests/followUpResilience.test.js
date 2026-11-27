/**
 * Wave 042 — resiliencia del follow-up post-aprobación.
 * Escenario del operador: el proveedor tira la conexión sobre el
 * auto-follow-up que informa el resultado de una tool aprobada — el
 * resultado NO se pierde: se re-encola y se re-intenta UNA vez; si vuelve
 * a fallar queda en cola para el próximo envío (sin loop infinito).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');

function makeElement(tag) {
    return {
        tagName: String(tag || 'div').toUpperCase(),
        className: '',
        innerHTML: '',
        textContent: '',
        value: '',
        style: {},
        children: [],
        parentNode: null,
        appendChild(child) {
            this.children.push(child);
            return child;
        },
        remove() {},
        setAttribute() {},
        querySelector() {
            return null;
        },
        querySelectorAll() {
            return [];
        },
        addEventListener() {},
        classList: {
            add() {},
            remove() {},
            contains() {
                return false;
            }
        }
    };
}

function sandboxFor() {
    const timers = [];
    const messagesDiv = makeElement('div');
    messagesDiv.id = 'messages';
    const promptInput = makeElement('textarea');
    const sentPrompts = [];
    const sandbox = {
        console,
        acquireVsCodeApi: () => ({ postMessage: () => {} }),
        setTimeout: (fn, ms) => {
            const entry = { fn, ms, fired: false };
            timers.push(entry);
            return timers.length;
        },
        clearTimeout: () => {},
        document: {
            getElementById: (id) => {
                if (id === 'messages') return messagesDiv;
                if (id === 'prompt') return promptInput;
                return null;
            },
            createElement: (tag) => makeElement(tag)
        }
    };
    sandbox._timersRef = timers;
    vm.createContext(sandbox);
    sandbox.send = function (isAuto) {
        sentPrompts.push({ auto: isAuto, text: String(promptInput.value || '') });
    };
    sandbox.setGenerationState = function () {};
    for (const file of [
        'chatUtils.js',
        'chatToolParser.js',
        'chatToolApproval.js',
        'chatWebTools.js',
        'chatTools.js',
        'chatMarkdown.js',
        'chatState.js',
        'chatToolFollowUp.js',
        'chatModelPicker.js',
        'chatTabs.js',
        'chatMessages.js',
        'chatStreamHandlers.js'
    ]) {
        vm.runInContext(fs.readFileSync(path.join(root, 'media', file), 'utf8'), sandbox);
    }
    // _lastUserPrompt se declara con let en chatState.js: asignar DESPUÉS de
    // cargar (antes la declaración la taparía).
    vm.runInContext("_lastUserPrompt = 'pregunta del operador'", sandbox);
    return { sandbox, timers, sentPrompts, promptInput };
}

const flush = (sandbox) => sandbox.flushToolBatch();
const fire = (sandbox, ms) => {
    for (const t of sandbox._timersRef.filter((x) => x.ms === ms && !x.fired)) {
        t.fired = true;
        t.fn();
    }
};

test('flujo feliz: flush → send(auto) → streamComplete limpia el pendiente', () => {
    const { sandbox, timers, sentPrompts } = sandboxFor();
    sandbox.recordToolResult('src/a.ts', 'contenido A');
    flush(sandbox);
    fire(sandbox, 300);
    assert.equal(sentPrompts.length, 1, 'auto-follow-up enviado');
    assert.equal(vm.runInContext('_pendingFollowUpBatch.length', sandbox), 1, 'pendiente armado');
    assert.equal(vm.runInContext('_readFilesBatch.length', sandbox), 0, 'batch consumido');

    sandbox.handleStreamControlMessage({ type: 'streamComplete', model: 'm' });
    assert.equal(vm.runInContext('_pendingFollowUpBatch', sandbox), null, 'streamComplete limpia');
    assert.equal(timers.filter((t) => t.ms === 2500).length, 0, 'sin reintento si todo fue bien');
});

test('proveedor tira la conexión: re-encola, avisa y re-intenta UNA vez', () => {
    const { sandbox, timers, sentPrompts } = sandboxFor();
    sandbox.recordToolResult('src/edit.ts', 'OK editado');
    flush(sandbox); // send #1
    fire(sandbox, 300);
    assert.equal(sentPrompts.length, 1);

    sandbox.handleStreamControlMessage({ type: 'streamError', error: 'Connection reset' });
    assert.equal(vm.runInContext('_readFilesBatch.length', sandbox), 1, 'resultado re-encolado');

    // dispara el reintento (timer de 2.5s) y el envío (timer de 300ms del flush)
    const retryTimer = timers.find((t) => t.ms === 2500);
    assert.ok(retryTimer, 'hay un reintento programado a 2.5s');
    fire(sandbox, 2500);
    fire(sandbox, 300);
    assert.equal(sentPrompts.length, 2, 'follow-up reenviado una vez');
    assert.equal(vm.runInContext('_pendingFollowUpBatch.length', sandbox), 1);

    // segunda caída: SIN tercer intento automático (anti-loop por label)
    const timersBefore = timers.length;
    sandbox.handleStreamControlMessage({ type: 'streamError', error: 'Connection reset 2' });
    assert.equal(vm.runInContext('_readFilesBatch.length', sandbox), 1, 'sigue en cola');
    assert.equal(
        timers.filter((t) => t.ms === 2500 && !t.fired).length,
        0,
        'no hay más reintentos automáticos'
    );
    assert.equal(timers.length, timersBefore);
    void sentPrompts;
});

test('abort del usuario: reencola SIN auto-retry y streamAborted no loop', () => {
    const { sandbox, timers, sentPrompts } = sandboxFor();
    sandbox.recordToolResult('src/x.ts', 'resultado');
    flush(sandbox);
    fire(sandbox, 300);
    sandbox.handleStreamControlMessage({ type: 'streamAborted' });
    assert.equal(vm.runInContext('_readFilesBatch.length', sandbox), 1, 'queda en cola');
    assert.equal(vm.runInContext('_pendingFollowUpBatch', sandbox), null);
    assert.equal(timers.filter((t) => t.ms === 2500).length, 0, 'abort = cero auto-retry');
    assert.equal(sentPrompts.length, 1);
});
