/**
 * Wave 025 — núcleo puro del bucle agéntico (core/agentLoopCore.ts).
 * Sinks, presupuesto, dedupe, abort y clasificación read-only/bloqueante,
 * sin ninguna dependencia de vscode (los scripts de streamChat son fake).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const core = require(path.join(__dirname, '..', 'out', 'core', 'agentLoopCore.js'));
const toolCalls = require(path.join(__dirname, '..', 'out', 'core', 'toolCalls.js'));

const SYSTEM = 'eres un agente';
const TASK = 'revisa el proyecto';

function toolCallText(tool, args) {
    return 'Analizo.\n[TOOL_CALL]' + JSON.stringify({ tool: tool, args: args }) + '[/END_TOOL]\n';
}

function baseOpts(extra) {
    return Object.assign(
        {
            initialMessages: [
                { role: 'system', content: SYSTEM },
                { role: 'user', content: TASK }
            ],
            maxSteps: 6,
            budgetTokens: 8000
        },
        extra || {}
    );
}

function makeCtx(scripts, exec) {
    const events = [];
    const execCalls = [];
    let calls = 0;
    const ctx = {
        streamChat: function () {
            const script = scripts[calls] || '';
            calls += 1;
            return Promise.resolve(script);
        },
        execTool: function (call) {
            execCalls.push(call);
            const res = exec ? exec(call) : { ok: true, output: 'FILE:' + (call.path || call.query || '') };
            return Promise.resolve(res);
        },
        sink: {
            onStepStart: (s) => events.push(['stepStart', s]),
            onEmptyReply: (s) => events.push(['emptyReply', s]),
            onBlockingTools: (a) => events.push(['blocking', a.slice()]),
            onToolStart: (c) => events.push(['toolStart', c.action, c.path || '']),
            onToolResult: (c, r) => events.push(['toolResult', c.action, r.ok]),
            onRethinking: () => events.push(['rethinking']),
            onBudgetExhausted: (n) => events.push(['budget', n])
        }
    };
    return { ctx: ctx, events: events, execCalls: execCalls, turns: () => calls };
}

test('respuesta libre: un paso, produced, sin tools ni sinks', async () => {
    const setup = makeCtx(['hola mundo']);
    const res = await core.runAgentLoopCore(setup.ctx, baseOpts());
    assert.equal(res.produced, true);
    assert.equal(res.reason, 'done');
    assert.equal(res.finalReply, 'hola mundo');
    assert.equal(res.stepsExecuted, 1);
    assert.deepEqual(res.toolRuns, []);
    assert.deepEqual(setup.execCalls, []);
    assert.deepEqual(
        res.messages.map((m) => m.role),
        ['system', 'user', 'assistant']
    );
    assert.deepEqual(setup.events, []);
});

test('tool read-only: se ejecuta, entra como role=tool y el loop continúa', async () => {
    const setup = makeCtx([toolCallText('read_file', { path: 'src/a.ts' }), 'listo, el archivo dice X']);
    const res = await core.runAgentLoopCore(setup.ctx, baseOpts());
    assert.equal(res.reason, 'done');
    assert.equal(res.produced, true);
    assert.equal(res.finalReply, 'listo, el archivo dice X');
    assert.equal(res.stepsExecuted, 2);
    assert.equal(setup.execCalls.length, 1);
    assert.equal(setup.execCalls[0].action, 'read_file');
    assert.equal(setup.execCalls[0].path, 'src/a.ts');
    assert.deepEqual(
        res.toolRuns.map((r) => ({ action: r.call.action, ok: r.ok })),
        [{ action: 'read_file', ok: true }]
    );
    const toolMsg = res.messages.find((m) => m.role === 'tool');
    assert.ok(toolMsg, 'el resultado de la tool entra como role=tool');
    assert.match(toolMsg.content, /FILE:src\/a\.ts/);
    assert.deepEqual(setup.events, [
        ['toolStart', 'read_file', 'src/a.ts'],
        ['toolResult', 'read_file', true],
        ['rethinking'],
        ['stepStart', 2]
    ]);
});

test('dedupe: dos tool calls idénticos en la misma respuesta ejecutan uno solo', async () => {
    const reply =
        toolCallText('read_file', { path: 'src/b.ts' }) + toolCallText('read_file', { path: 'src/b.ts' });
    const setup = makeCtx([reply, 'fin']);
    const res = await core.runAgentLoopCore(setup.ctx, baseOpts());
    assert.equal(res.reason, 'done');
    assert.equal(setup.execCalls.length, 1);
    assert.equal(res.toolRuns.length, 1);
    assert.equal(res.toolRuns[0].call.path, 'src/b.ts');
});

test('tool bloqueante (write_file) corta el loop con aviso y sin ejecutarla', async () => {
    const reply = toolCallText('write_file', { path: 'src/x.ts', content: 'cambios' });
    const setup = makeCtx([reply]);
    const res = await core.runAgentLoopCore(setup.ctx, baseOpts());
    assert.equal(res.reason, 'blocking-tool');
    assert.equal(res.produced, true);
    assert.equal(res.finalReply, reply);
    assert.deepEqual(setup.execCalls, []);
    assert.ok(setup.events.some((e) => e[0] === 'blocking' && e[1][0] === 'write_file'));
    assert.ok(!res.messages.some((m) => m.role === 'tool'), 'la tool bloqueante no entra al transcript');
});

test('presupuesto agotado: budget sink, produced=false y fallback al último assistant', async () => {
    const s0 = toolCallText('search', { query: 'uno' });
    const s1 = toolCallText('search', { query: 'dos' });
    const setup = makeCtx([s0, s1]);
    const res = await core.runAgentLoopCore(setup.ctx, baseOpts({ maxSteps: 2 }));
    assert.equal(res.reason, 'budget');
    assert.equal(res.produced, false);
    assert.equal(res.stepsExecuted, 2);
    assert.equal(res.finalReply, s1);
    assert.ok(
        setup.events.some((e) => e[0] === 'budget' && e[1] === 2),
        'sink budget con maxSteps'
    );
    assert.equal(setup.execCalls.length, 2);
});

test('respuesta vacía: emptyReply sink, cero herramientas, corta el loop', async () => {
    const setup = makeCtx(['']);
    const res = await core.runAgentLoopCore(setup.ctx, baseOpts());
    assert.equal(res.reason, 'empty-reply');
    assert.equal(res.produced, false);
    assert.equal(res.finalReply, '');
    assert.equal(setup.turns(), 1, 'no hay un segundo turno tras la respuesta vacía');
    assert.ok(setup.events.some((e) => e[0] === 'emptyReply' && e[1] === 1));
    assert.deepEqual(setup.execCalls, []);
});

test('abort antes de arrancar: ni un turno y reason aborted', async () => {
    const setup = makeCtx(['nunca se consume']);
    const ac = new AbortController();
    ac.abort();
    const res = await core.runAgentLoopCore(setup.ctx, baseOpts({ signal: ac.signal }));
    assert.equal(res.reason, 'aborted');
    assert.equal(res.produced, false);
    assert.equal(setup.turns(), 0);
    assert.ok(
        setup.events.every((e) => e[0] !== 'budget'),
        'no avisa presupuesto en abort'
    );
});

test('abort durante la ejecución de tools: corta con reason aborted', async () => {
    const ac = new AbortController();
    const setup = makeCtx([toolCallText('read_file', { path: 'c.ts' }), 'listo'], () => {
        ac.abort();
        return { ok: true, output: 'FILE:c' };
    });
    const res = await core.runAgentLoopCore(setup.ctx, baseOpts({ signal: ac.signal }));
    assert.equal(res.reason, 'aborted');
    assert.equal(res.produced, false);
    assert.equal(setup.turns(), 1, 'el segundo turno nunca corre');
    assert.equal(setup.execCalls.length, 1);
});

test('presupuesto chico: recorta pero preserva system y la tarea original', async () => {
    const setup = makeCtx([toolCallText('read_file', { path: 'big.ts' }), 'ok'], () => ({
        ok: true,
        output: 'X'.repeat(500)
    }));
    const res = await core.runAgentLoopCore(setup.ctx, baseOpts({ budgetTokens: 10 }));
    assert.equal(res.produced, true);
    assert.equal(res.messages[0].role, 'system');
    const firstUser = res.messages.find((m) => m.role === 'user' && m.content === TASK);
    assert.ok(firstUser, 'la tarea original siempre se preserva');
});

test('extractToolCalls / isReadOnlyAction / toolTargetOf (helpers reubicados)', () => {
    const parsed = toolCalls.extractToolCalls(
        '{"tool":"list_dir","args":{"path":"src"}}\n{"tool":"write_file","command":"rm"}'
    );
    assert.equal(parsed.length, 1, 'solo la primera forma suelta entra (balance simple)');
    assert.equal(parsed[0].action, 'list_dir');
    assert.equal(parsed[0].path, 'src');
    assert.equal(toolCalls.isReadOnlyAction('READ_FILE'), true, 'case-insensitive');
    assert.equal(toolCalls.isReadOnlyAction('write_file'), false);
    assert.equal(core.toolTargetOf({ action: 'read_file', path: 'src/x.ts' }), 'src/x.ts');
    assert.equal(core.toolTargetOf({ action: 'search', query: 'hola' }), 'hola');
});

test('wave 056: opencode_delegate parsea el prompt y no corta el loop', () => {
    const parsed = toolCalls.extractToolCalls(
        toolCallText('opencode_delegate', { prompt: 'revisá cómo se autentica el chat' })
    );
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].action, 'opencode_delegate');
    assert.equal(parsed[0].prompt, 'revisá cómo se autentica el chat');
    assert.equal(toolCalls.isReadOnlyAction('opencode_delegate'), true);
});

test('wave 057: extractToolCalls conserva start_line/end_line', () => {
    const parsed = toolCalls.extractToolCalls(
        toolCallText('read_file', { path: 'src/a.ts', start_line: 10, end_line: 20 })
    );
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].startLine, 10);
    assert.equal(parsed[0].endLine, 20);
});

test('wave 100: extractToolCalls acepta {"name","arguments"} y check sin target', () => {
    const openai = toolCalls.extractToolCalls('<tool_call>{"name":"check","arguments":{}}</tool_call>');
    assert.equal(openai.length, 1);
    assert.equal(openai[0].action, 'check');

    const withArgs = toolCalls.extractToolCalls('{"name":"read_file","arguments":{"path":"src/a.ts"}}');
    assert.equal(withArgs.length, 1);
    assert.equal(withArgs[0].action, 'read_file');
    assert.equal(withArgs[0].path, 'src/a.ts');
});
