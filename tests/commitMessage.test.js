/** Wave 121 — generador de commits: prompt con estilo + diff acotado. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');

const vscodeStub = { workspace: { getConfiguration: () => ({ get: (_k, fb) => fb }) } };
const originalLoad = Module._load;
Module._load = function (r, p, m) {
    if (r === 'vscode') return vscodeStub;
    return originalLoad.call(this, r, p, m);
};
const cm = require(path.join(__dirname, '..', 'out', 'core', 'commitMessage.js'));
Module._load = originalLoad;

test('buildCommitPrompt: convencional + español + diff incluido', () => {
    const msgs = cm.buildCommitPrompt('diff --git a/x.ts b/x.ts\n+linea', 'f1e0e7e feat(mcp): algo');
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0].role, 'user');
    assert.ok(msgs[0].content.includes('convencional'));
    assert.ok(msgs[0].content.includes('español'));
    assert.ok(msgs[0].content.includes('STAGED DIFF:'));
    assert.ok(msgs[0].content.includes('+linea'));
    assert.ok(msgs[0].content.includes('f1e0e7e feat(mcp): algo'));
});

test('buildCommitPrompt: diff gigante se recorta con marcador', () => {
    const diff = 'x'.repeat(20000);
    const msgs = cm.buildCommitPrompt(diff, '');
    assert.ok(msgs[0].content.includes('diff recortado'));
    assert.ok(msgs[0].content.length < 14000);
});
