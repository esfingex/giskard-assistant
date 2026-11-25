/**
 * Wave 054 — el loop local (Ollama host-side) debe usar el mismo fusible de
 * rondas que el webview y el Agent Manager. El bug: MAX_AGENT_STEPS = 6
 * hardcodeado ignoraba giskard-assistant.maxToolRounds (default 24).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('wave 054: agentLoop lee maxToolRounds y no hardcodea 6', () => {
    const src = read('src/adapters/agentLoop.ts');
    assert.match(src, /clampToolRounds/);
    assert.match(src, /get<number>\('maxToolRounds', DEFAULT_MAX_TOOL_ROUNDS\)/);
    assert.match(src, /maxSteps,/);
    assert.doesNotMatch(src, /const\s+MAX_AGENT_STEPS\s*=/);
});
