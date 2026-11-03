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
    setTimeout: (fn) => fn(), // ejecuta el re-prompt automático de flushToolBatch síncrono
};
vm.createContext(sandbox);

// Orden real de carga (htmlShell): chatUtils -> chatState -> chatMessages
// (chatTools.js solo aporta parseToolCalls para el fixture del test 3)
for (const file of ['chatUtils.js', 'chatState.js', 'chatMessages.js', 'chatTools.js']) {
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

// ── Test 1: flushToolBatch respeta el presupuesto de rondas por turno ────────

test('flushToolBatch: 6 re-inyecciones por defecto, la 7.ª se descarta con aviso', () => {
    vm.runInContext('_lastUserPrompt = "analiza el proyecto"; _toolReinjectCount = 0;', sandbox);

    const refill = () =>
        vm.runInContext(
            '_readFilesBatch.push({ path: "a.ts", content: "x".repeat(7000) });',
            sandbox
        );

    // Ciclos 1..6: re-inyectan (flujo agéntico legítimo de lectura multi-paso)
    for (let i = 0; i < 6; i++) {
        refill();
        vm.runInContext('flushToolBatch()', sandbox);
        assert.equal(sendCalls().length, i + 1);
        assert.equal(systemMsgs().length, 0);
        assert.ok(promptStub.value.includes('File `a.ts`'), 'el followUp debe contener el archivo');
    }

    // Ciclo 7: presupuesto agotado — descarta el batch, avisa y NO re-envía
    refill();
    vm.runInContext('flushToolBatch()', sandbox);
    assert.equal(sendCalls().length, 6, 'la 7.ª re-inyección no debe ejecutar send()');
    assert.equal(systemMsgs().length, 1, 'debe mostrar aviso de límite');
    assert.ok(
        String(systemMsgs()[0].html).includes('6'),
        'el aviso debe reportar el presupuesto configurado'
    );
    assert.equal(vm.runInContext('_readFilesBatch.length', sandbox), 0, 'el batch se limpia igual');
});

test('flushToolBatch: el presupuesto baja si maxToolRounds=2 (compatibilidad wave 013)', () => {
    vm.runInContext('_lastUserPrompt = "x"; _toolReinjectCount = 0; _maxToolRounds = 2;', sandbox);
    sendCalls().length = 0;
    systemMsgs().length = 0;

    const refill = () =>
        vm.runInContext('_readFilesBatch.push({ path: "a.ts", content: "x" });', sandbox);

    refill();
    vm.runInContext('flushToolBatch()', sandbox);
    refill();
    vm.runInContext('flushToolBatch()', sandbox);
    assert.equal(sendCalls().length, 2);

    refill();
    vm.runInContext('flushToolBatch()', sandbox);
    assert.equal(sendCalls().length, 2, 'la 3.ª re-inyección no debe ejecutar send()');
    assert.equal(systemMsgs().length, 1, 'debe mostrar aviso de límite');

    vm.runInContext('_maxToolRounds = 6;', sandbox);
});

// ── Test 2: el dispatch tras streamComplete respeta hostManaged y el cap ────

test('chatRouter: guard anti double-dispatch con hostManaged y presupuesto configurable', () => {
    const routerSrc = fs.readFileSync(path.join(root, 'media', 'chatRouter.js'), 'utf8');
    assert.ok(
        routerSrc.includes('!message.hostManaged'),
        'streamComplete debe ignorar tool calls ya ejecutadas por el host'
    );
    assert.ok(
        routerSrc.includes('_toolCallDepth < _maxToolRounds'),
        'dispatch webview-side debe respetar el presupuesto anti-loop por turno'
    );
    assert.ok(
        routerSrc.includes("case 'toolLoopLimits'"),
        'el webview debe aceptar toolLoopLimits del host'
    );
});

test('chatStateHandlers: publica maxToolRounds acotado a [1, 20]', () => {
    const src = fs.readFileSync(path.join(root, 'src', 'adapters', 'chatStateHandlers.ts'), 'utf8');
    assert.ok(src.includes("config.get<number>('maxToolRounds', 6)"), 'default 6');
    assert.ok(src.includes("type: 'toolLoopLimits'"), 'debe publicar toolLoopLimits');
    assert.ok(src.includes('Math.min(20, Math.max(1'), 'debe acotar el rango');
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

test('agentLoop.ts: streamComplete del loop lleva hostManaged=true', () => {
    const src = fs.readFileSync(path.join(root, 'src', 'adapters', 'agentLoop.ts'), 'utf8');
    assert.ok(
        src.includes("postMessage({ type: 'streamComplete', model, tabId, hostManaged: true })"),
        'el loop host-side debe marcar streamComplete con hostManaged'
    );
});
