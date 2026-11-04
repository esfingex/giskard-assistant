// Regresión: la barra "Aplicar último bloque de código" aparecía incluso
// cuando el usuario solo pidió analizar el proyecto y no había ningún bloque
// aplicable (los ejemplos de código suelen estar dentro del razonamiento).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');

function makeNode(tag, options = {}) {
    const node = {
        tagName: String(tag || 'div').toUpperCase(),
        id: options.id || '',
        className: options.className || '',
        style: {},
        children: [],
        parentNode: null,
        innerText: options.innerText || '',
        textContent: '',
        value: '',
        open: false,
        classList: {
            contains(name) {
                return String(node.className).split(/\s+/).indexOf(name) !== -1;
            }
        },
        appendChild(child) {
            child.parentNode = node;
            node.children.push(child);
            return child;
        },
        insertBefore(newNode, reference) {
            const idx = node.children.indexOf(reference);
            newNode.parentNode = node;
            if (idx === -1) node.children.push(newNode);
            else node.children.splice(idx, 0, newNode);
            return newNode;
        },
        remove() {
            if (node.parentNode) {
                const idx = node.parentNode.children.indexOf(node);
                if (idx !== -1) node.parentNode.children.splice(idx, 1);
            }
        },
        querySelector(selector) {
            if (selector === 'code') return options.code || null;
            if (selector === '.apply-last-code-bar') {
                return node.children.find((c) => c.className === 'apply-last-code-bar') || null;
            }
            return null;
        },
        querySelectorAll(selector) {
            if (selector === 'pre') return options.pres || [];
            return [];
        },
        closest(selector) {
            if (options.inThinking && selector === '.think-content') return {};
            return null;
        },
        setAttribute() {},
        addEventListener() {},
        focus() {}
    };
    return node;
}

const sandbox = {
    acquireVsCodeApi: () => ({ postMessage: () => {} }),
    console,
    document: {
        createElement(tag) {
            return makeNode(tag);
        }
    }
};
vm.createContext(sandbox);
vm.runInContext(
    fs.readFileSync(path.join(root, 'media', 'chatUtils.js'), 'utf8'),
    sandbox
);

function codeBlock(codeText, className, inThinking) {
    const code = makeNode('code', { innerText: codeText, className: className || '' });
    return makeNode('pre', { innerText: codeText, code: code, inThinking: !!inThinking });
}

function answerWith(pres) {
    const container = makeNode('div', { pres });
    pres.forEach((pre) => container.appendChild(pre));
    return container;
}

function hasApplyBar(container) {
    return container.children.some((c) => c.className === 'apply-last-code-bar');
}

test('attachCodeBlockActions: código dentro del razonamiento no ofrece aplicar', () => {
    const container = answerWith([
        codeBlock('linea 1\nlinea 2\nlinea 3\nlinea 4', 'language-ts', true)
    ]);
    sandbox.attachCodeBlockActions(container);
    assert.equal(hasApplyBar(container), false);
    assert.equal(
        container.children.some((c) => c.className === 'code-box'),
        false,
        'el razonamiento no se envuelve con acciones de código'
    );
});

test('attachCodeBlockActions: bloque visible sin ruta no ofrece aplicar', () => {
    const container = answerWith([
        codeBlock('const x = 1;\nconst y = 2;\nconsole.log(x + y);', 'language-js')
    ]);
    sandbox.attachCodeBlockActions(container);
    assert.equal(hasApplyBar(container), false);
    assert.equal(
        container.children.some((c) => c.className === 'code-box'),
        true,
        'el bloque visible conserva sus acciones por bloque'
    );
});

test('attachCodeBlockActions: bloque con ruta declara un único aplicar', () => {
    const container = answerWith([
        codeBlock('// src/foo.ts\nexport const x = 1;\nexport const y = 2;', 'language-ts')
    ]);
    sandbox.attachCodeBlockActions(container);
    const bars = container.children.filter((c) => c.className === 'apply-last-code-bar');
    assert.equal(bars.length, 1);
    const [btn, hint] = bars[0].children;
    assert.equal(btn.textContent, 'Aplicar bloque');
    assert.equal(btn.className, 'giskard-btn giskard-btn-primary', 'acción única de la barra = peso primario');
    assert.equal(hint.textContent, 'src/foo.ts');
    assert.equal(hint.className, 'apply-last-code-hint', 'path como chip legible (badge)');
    assert.doesNotMatch(btn.textContent, /🚀|último/i);
});

test('wave 039: prosa previa que menciona un archivo NO hace aplicable el bloque', () => {
    // Era la causa del "Aplicar bloque — package.json" bajo un análisis puro:
    // la heurística del elemento previo (previousElementSibling) regalaba la ruta.
    const container = answerWith([
        codeBlock('{\n  "name": "giskard-assistant",\n  "version": "4.8.0"\n}', 'language-json')
    ]);
    const proseBefore = makeNode('p');
    proseBefore.innerText = 'El script vive en package.json y el bundling pesa ~12 MB.';
    proseBefore.previousElementSibling = null;
    container.children.unshift(proseBefore);

    sandbox.attachCodeBlockActions(container);
    assert.equal(hasApplyBar(container), false, 'sin ruta declarada en el bloque = sin aplicar');
});

test('attachCodeBlockActions: un comando shell no se propone como cambio de archivo', () => {
    const container = answerWith([
        codeBlock('npm test\nnpm run verify\ngit status', 'language-bash')
    ]);
    sandbox.attachCodeBlockActions(container);
    assert.equal(hasApplyBar(container), false);
});
