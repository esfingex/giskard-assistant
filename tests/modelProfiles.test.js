/**
 * Waves 131/132 — perfiles de modelo (reasoner) + escalada del repeat guard.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const mp = require(path.join(root, 'out', 'core', 'modelProfiles.js'));

// ── 131: detección de reasoner + presupuestos ──

test('isReasonerModel: nemotron-3/ultra/550b/r1 sí; qwen-coder no', () => {
    assert.equal(mp.isReasonerModel('nvidia/nemotron-3-ultra-550b-a55b'), true);
    assert.equal(mp.isReasonerModel('deepseek-r1'), true);
    assert.equal(mp.isReasonerModel('qwen3-coder:30b'), false);
    assert.equal(mp.isReasonerModel(''), false);
});

test('outputBudgetFor: reasoner x4 con tope; obrero intacto', () => {
    assert.equal(mp.outputBudgetFor('nvidia/nemotron-3-ultra-550b-a55b', 8192), 24576);
    assert.equal(mp.outputBudgetFor('nvidia/nemotron-3-ultra-550b-a55b', undefined), 24576);
    assert.equal(mp.outputBudgetFor('qwen3-coder:30b', 8192), 8192); // sin tocar
    // cap: no pasa del tope
    assert.equal(mp.outputBudgetFor('nvidia/nemotron-3-ultra-550b-a55b', 60000), 32768);
});

test('stepsFor: reasoner x2 con tope 24; obrero igual', () => {
    assert.equal(mp.stepsFor('nvidia/nemotron-3-ultra-550b-a55b', 6), 12);
    assert.equal(mp.stepsFor('nvidia/nemotron-3-ultra-550b-a55b', 50), 24);
    assert.equal(mp.stepsFor('qwen3-coder:30b', 6), 6);
});

// ── 132: escalada del repeat guard (3 repeticiones → mensaje al operador) ──

test('repeat guard: al 2º bloqueo seguido avisa al operador y corta', () => {
    const posted = [];
    const feedback = [];
    const messagesDiv = {
        children: [],
        scrollTop: 0,
        scrollHeight: 100,
        appendChild(el) {
            this.children.push(el);
            return el;
        }
    };
    const sandbox = {
        acquireVsCodeApi: () => ({ postMessage: (m) => posted.push(m) }),
        console,
        setTimeout: () => 0,
        clearTimeout() {},
        document: {
            getElementById: (id) => (id === 'messages' ? messagesDiv : null),
            createElement: () => ({
                children: [],
                appendChild(el) {
                    return el;
                },
                style: {}
            })
        },
        _toolPermissionMode: 'ask',
        _pendingApproval: false,
        _toolSeqBusy: false,
        _userStoppedGeneration: false,
        _subTabs: [{ id: '_main', isGenerating: false }],
        _activeTabId: '_main',
        queueToolFeedback: (label, content) => feedback.push({ label, content })
    };
    vm.createContext(sandbox);
    for (const f of [
        'chatUtils.js',
        'chatJsonRepair.js',
        'chatToolParser.js',
        'chatMcpTool.js',
        'chatWebTools.js',
        'chatToolApproval.js',
        'chatTools.js'
    ]) {
        vm.runInContext(fs.readFileSync(path.join(root, 'media', f), 'utf8'), sandbox);
    }
    // mismo read_file 3 veces (comportamiento wave 087, confirmado en vivo):
    // 1º corre (pill 📖), 2º bloquea con feedback 🔁, 3º ESCALA: ⛔ bucle
    // cortado + consejo al operador (cambiar modelo / reformular) SIN feedback
    // extra al modelo.
    sandbox.executeToolCall({ action: 'read_file', path: 'plan.md' });
    sandbox.executeToolCall({ action: 'read_file', path: 'plan.md' });
    assert.equal(feedback.length, 1, 'el 2º bloquea con feedback');
    sandbox.executeToolCall({ action: 'read_file', path: 'plan.md' });
    assert.equal(feedback.length, 1, 'el 3º NO realimenta más (escalada 087)');
    const domText = messagesDiv.children.map((el) => el.innerHTML || '').join(' ');
    assert.ok(domText.includes('se repitió sin avanzar'), 'la escalada 087 avisa al operador');
    assert.ok(domText.includes('Cambiá el modelo'), 'con el consejo concreto');
});
