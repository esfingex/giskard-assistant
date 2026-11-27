// Regresión wave 013 — muerte silenciosa del loop agéntico.
// node:test + vm: cargan el código del webview sin DOM (patrón chatUtils.test.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');

// ── Sandbox mínimo: document.getElementById solo resuelve 'prompt' ──────────
const promptStub = { value: '' };
const sandbox = {
    acquireVsCodeApi: () => ({ postMessage: () => {} }),
    console,
    document: { getElementById: (id) => (id === 'prompt' ? promptStub : null) },
    window: { addEventListener: () => {} },
    setTimeout: (fn) => fn() // ejecuta el re-prompt automático de flushToolBatch síncrono
};
vm.createContext(sandbox);

// Orden real de carga (htmlShell): chatUtils -> chatState -> chatMessages
// (chatTools.js solo aporta parseToolCalls para el fixture del test 3)
for (const file of [
    'chatUtils.js',
    'chatState.js',
    'chatToolFollowUp.js',
    'chatMessages.js',
    'chatToolParser.js',
    'chatToolApproval.js',
    'chatWebTools.js',
    'chatTools.js'
]) {
    vm.runInContext(fs.readFileSync(path.join(root, 'media', file), 'utf8'), sandbox);
}

// Stubs de entorno: send real vive en chatView.js (no cargado aquí) y
// appendSystemMessage se reasigna para capturar las llamadas de guardia.
vm.runInContext('var _sendCalls = []; send = function (auto) { _sendCalls.push(auto || false); };', sandbox);
vm.runInContext(
    'var _systemMsgs = []; appendSystemMessage = function (html, icon) { _systemMsgs.push({ html: html, icon: icon }); };',
    sandbox
);

const sendCalls = () => vm.runInContext('_sendCalls', sandbox);
const systemMsgs = () => vm.runInContext('_systemMsgs', sandbox);

/** Estado limpio por test: defaults de wave 023 (24 rondas, 16k tokens). */
function resetTurn({ rounds = 24, tokens = 16000 } = {}) {
    vm.runInContext(
        `
        _lastUserPrompt = "analiza el proyecto";
        _toolReinjectCount = 0;
        _toolCallDepth = 0;
        _maxToolRounds = ${rounds};
        _toolContextTokens = ${tokens};
        _turnToolResults = [];
        _readFilesBatch = [];
        _toolBudgetNoticed = false;
        _sendCalls.length = 0;
        _systemMsgs.length = 0;
        document.getElementById('prompt').value = '';
        `,
        sandbox
    );
}

// ── Test 1: flushToolBatch respeta las rondas (fusible) y el presupuesto de tokens ──

test('flushToolBatch: 24 rondas por defecto, la 25.ª se descarta con aviso', () => {
    resetTurn();

    const refill = () => vm.runInContext('recordToolResult("a.ts", "x".repeat(7000));', sandbox);

    // Ciclos 1..24: re-inyectan (exploración legítima multi-paso)
    for (let i = 0; i < 24; i++) {
        refill();
        vm.runInContext('flushToolBatch()', sandbox);
        assert.equal(sendCalls().length, i + 1);
        assert.equal(systemMsgs().length, 0);
        assert.ok(promptStub.value.includes('File `a.ts`'), 'el followUp debe contener el archivo');
    }

    // Ciclo 25: fusible agotado — descarta el batch, avisa y NO re-envía
    refill();
    vm.runInContext('flushToolBatch()', sandbox);
    assert.equal(sendCalls().length, 24, 'la 25.ª re-inyección no debe ejecutar send()');
    assert.equal(systemMsgs().length, 1, 'debe mostrar aviso del fusible');
    assert.ok(String(systemMsgs()[0].html).includes('24'), 'el aviso debe reportar el fusible configurado');
    assert.equal(vm.runInContext('_readFilesBatch.length', sandbox), 0, 'el batch se limpia igual');
});

test('flushToolBatch: el fusible baja si maxToolRounds=2', () => {
    resetTurn({ rounds: 2 });

    const refill = () => vm.runInContext('recordToolResult("a.ts", "x");', sandbox);

    refill();
    vm.runInContext('flushToolBatch()', sandbox);
    refill();
    vm.runInContext('flushToolBatch()', sandbox);
    assert.equal(sendCalls().length, 2);

    refill();
    vm.runInContext('flushToolBatch()', sandbox);
    assert.equal(sendCalls().length, 2, 'la 3.ª re-inyección no debe ejecutar send()');
    assert.equal(systemMsgs().length, 1, 'debe mostrar aviso del fusible');
});

// ── Test 1b: presupuesto real por tokens (wave 023) ──────────────────────────

test('buildToolFollowUp: envía el archivo completo si entra en el presupuesto', () => {
    resetTurn({ tokens: 16000 });
    const content = 'x'.repeat(7000); // ~2.2k tokens: antes moría en el cap de 6k chars
    vm.runInContext(
        `recordToolResult("src/mediano.ts", ${JSON.stringify(content)}); var _built = buildToolFollowUp();`,
        sandbox
    );
    const built = vm.runInContext('_built', sandbox);
    assert.equal(built.truncated, 0);
    assert.equal(built.omitted, 0);
    assert.ok(built.text.includes(content), 'el contenido de 7k chars debe viajar completo');
    assert.ok(built.used <= 16000);
});

test('buildToolFollowUp: recorta el archivo más nuevo y reporta el marcador', () => {
    resetTurn({ tokens: 1200 });
    vm.runInContext(
        `recordToolResult("src/grande.ts", "x".repeat(20000)); var _built = buildToolFollowUp();`,
        sandbox
    );
    const built = vm.runInContext('_built', sandbox);
    assert.equal(built.truncated, 1);
    assert.equal(built.omitted, 0);
    assert.ok(built.text.includes('recortado por presupuesto de tokens'));
    assert.ok(built.used <= 1200, `el follow-up debe caber en 1200 tokens (usó ${built.used})`);
});

test('buildToolFollowUp: conserva lo más reciente y lista las rutas omitidas', () => {
    resetTurn({ tokens: 700 });
    vm.runInContext(
        `
        recordToolResult("src/viejo1.ts", "a".repeat(4000));
        recordToolResult("src/viejo2.ts", "b".repeat(4000));
        recordToolResult("src/nuevo.ts", "c".repeat(4000));
        var _built = buildToolFollowUp();
        `,
        sandbox
    );
    const built = vm.runInContext('_built', sandbox);
    assert.ok(built.omitted >= 2, 'los archivos viejos deben quedar fuera');
    assert.ok(built.text.includes('File `src/nuevo.ts`'), 'lo más reciente se conserva');
    assert.ok(built.text.includes('omitido(s) por presupuesto de tokens'));
    assert.ok(built.text.includes('src/viejo1.ts'));
});

test('recordToolResult: deduplica por ruta y conserva la última lectura', () => {
    resetTurn({ tokens: 16000 });
    vm.runInContext(
        `
        recordToolResult("src/a.ts", "version vieja");
        recordToolResult("src/a.ts", "version nueva");
        `,
        sandbox
    );
    assert.equal(vm.runInContext('_turnToolResults.length', sandbox), 1);
    assert.equal(vm.runInContext('_turnToolResults[0].content', sandbox), 'version nueva');
    assert.equal(vm.runInContext('_readFilesBatch.length', sandbox), 2, 'el batch inmediato no se deduplica');
});

test('resetTurnToolContext: un turno real arranca sin resultados acumulados', () => {
    resetTurn();
    vm.runInContext('recordToolResult("src/a.ts", "x"); resetTurnToolContext();', sandbox);
    assert.equal(vm.runInContext('_turnToolResults.length', sandbox), 0);
    assert.equal(vm.runInContext('_toolBudgetNoticed', sandbox), false);
});

// ── Test 2: el dispatch tras streamComplete respeta hostManaged y el cap ────

test('chatRouter/chatStreamHandlers: guard anti double-dispatch con hostManaged y presupuesto configurable', () => {
    // wave 026: el streamComplete (y su guard) vive en chatStreamHandlers.js
    const streamSrc = fs.readFileSync(path.join(root, 'media', 'chatStreamHandlers.js'), 'utf8');
    assert.ok(
        streamSrc.includes('!message.hostManaged'),
        'streamComplete debe ignorar tool calls ya ejecutadas por el host'
    );
    assert.ok(
        streamSrc.includes('_toolCallDepth < _maxToolRounds'),
        'dispatch webview-side debe respetar el presupuesto anti-loop por turno'
    );

    const routerSrc = fs.readFileSync(path.join(root, 'media', 'chatRouter.js'), 'utf8');
    assert.ok(routerSrc.includes("case 'toolLoopLimits'"), 'el webview debe aceptar toolLoopLimits del host');
});

test('chatStateHandlers/promptHandlers: publican rondas y presupuesto de tokens', () => {
    const stateSrc = fs.readFileSync(path.join(root, 'src', 'adapters', 'chatStateHandlers.ts'), 'utf8');
    assert.ok(
        stateSrc.includes("config.get<number>('maxToolRounds', DEFAULT_MAX_TOOL_ROUNDS)"),
        'default desde toolBudget'
    );
    assert.ok(stateSrc.includes("type: 'toolLoopLimits'"), 'debe publicar toolLoopLimits');
    assert.ok(stateSrc.includes('clampToolRounds'), 'debe acotar las rondas');
    assert.ok(stateSrc.includes('contextTokens'), 'debe publicar el presupuesto de tokens');

    const promptSrc = fs.readFileSync(path.join(root, 'src', 'adapters', 'promptHandlers.ts'), 'utf8');
    assert.ok(
        promptSrc.includes('resolveToolContextTokens('),
        'el presupuesto debe calcularse según la ventana del modelo'
    );
    assert.ok(
        promptSrc.includes('toolContextShare(isRemoteConnection)'),
        'el reparto cambia entre remoto y giskard-sys'
    );
    assert.ok(
        promptSrc.includes("config.get<number>('maxToolContextTokens', 0)"),
        'el override absoluto debe respetarse'
    );
});

test('send: solo el envío real del usuario resetea los caps anti-loop', () => {
    const viewSrc = fs.readFileSync(path.join(root, 'media', 'chatView.js'), 'utf8');
    assert.ok(
        viewSrc.includes('function send(isAutoFollowUp)'),
        'send debe distinguir envío de usuario vs re-prompt automático'
    );
    assert.ok(
        viewSrc.includes('if (!isAutoFollowUp)'),
        'el reset de caps debe ser condicional al envío del usuario'
    );
    assert.ok(
        viewSrc.includes('autoFollowUp: !!isAutoFollowUp'),
        'el host debe saber si el envío es automático para no duplicar contexto en el historial'
    );
    assert.ok(
        viewSrc.includes('if (!isAutoFollowUp) _lastUserPrompt = prompt;'),
        'el follow-up automático no debe reemplazar la pregunta original del turno'
    );
});

// ── Test 3: la causa raíz documentada (multi-step text produce tool calls) ───

test('parseToolCalls: el texto acumulado multi-paso reproduce la doble lectura', () => {
    // rawText acumulado tras un turno de host-loop: paso 1 pidió leer +
    // pills [🔧 OK] + paso 2 (disconnect confirm requires router; fixture here)
    const multiStep =
        '[TOOL_CALL]{"action":"read_file","path":"src/a.ts"}[/END_TOOL]' +
        '\n\n[🔧 OK read_file src/a.ts]\n\nRespuesta final del modelo.';
    const { toolCalls } = sandbox.parseToolCalls(multiStep);
    assert.equal(toolCalls.length, 1);
    assert.equal(toolCalls[0].action, 'read_file');
    // Es exactamente el set que el host-loop YA ejecutó — si el webview lo
    // re-dispatcha (sin guard hostManaged) los archivos se leen dos veces.
});

// ── Test 4: el host publica hostManaged en el streamComplete del loop ───────

test('agentLoop.ts: streamComplete marca hostManaged salvo blocking-tool (wave 062)', () => {
    const src = fs.readFileSync(path.join(root, 'src', 'adapters', 'agentLoop.ts'), 'utf8');
    assert.ok(
        src.includes("const hostManaged = result.reason !== 'blocking-tool'"),
        'el loop debe distinguir tools bloqueantes para despachar la tarjeta'
    );
    assert.ok(
        src.includes("postMessage({ type: 'streamComplete', model, tabId, hostManaged })"),
        'el loop host-side debe publicar hostManaged'
    );
});

test('wave 062: Stop bloquea el follow-up pendiente del webview', () => {
    resetTurn();
    vm.runInContext(
        '_userStoppedGeneration = true; recordToolResult("a.ts", "x"); flushToolBatch();',
        sandbox
    );
    assert.equal(sendCalls().length, 0, 'el timer no debe reanudar tras Stop');
    assert.equal(vm.runInContext('_readFilesBatch.length', sandbox), 0);
    vm.runInContext('_userStoppedGeneration = false;', sandbox);
});
