/**
 * Wave 072 — anti-repetición de tools.
 *
 * Visto en la instancia real: nemotron llamó 24 veces a `list_dir` con los
 * mismos argumentos (`path: "."`) y agotó el tope de rondas sin escribir nada.
 * El follow-up ahora recuerda qué tools ya corrieron y el dispatcher no
 * re-ejecuta una llamada idéntica: devuelve el resultado que ya existía y pide
 * avanzar.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (...files) => files.map((f) => fs.readFileSync(path.join(root, 'media', f), 'utf8')).join('\n');

const sandbox = {
    console,
    acquireVsCodeApi: () => ({ postMessage() {} }),
    document: { addEventListener() {}, getElementById: () => null },
    window: { addEventListener() {} },
    setTimeout: (fn) => fn(),
    clearTimeout() {}
};
vm.createContext(sandbox);
vm.runInContext(read('chatUtils.js'), sandbox);

test('wave 072: la clave distingue argumentos pero no el orden de las props', () => {
    const key = (a, c) =>
        vm.runInContext(`turnToolCallKey(${JSON.stringify(a)}, ${JSON.stringify(c)})`, sandbox);
    assert.equal(key('list_dir', { path: '.' }), key('list_dir', { path: '.' }));
    assert.notEqual(key('list_dir', { path: '.' }), key('list_dir', { path: 'src' }));
    assert.notEqual(key('read_file', { path: 'a.ts' }), key('read_file', { path: 'a.ts', startLine: 1 }));
});

test('wave 072: write_file sólo se considera repetida si el contenido es igual', () => {
    const key = (a, c) =>
        vm.runInContext(`turnToolCallKey(${JSON.stringify(a)}, ${JSON.stringify(c)})`, sandbox);
    assert.equal(
        key('write_file', { path: 'a.py', content: 'print(1)' }),
        key('write_file', { path: 'a.py', content: 'print(1)' })
    );
    assert.notEqual(
        key('write_file', { path: 'a.py', content: 'print(1)' }),
        key('write_file', { path: 'a.py', content: 'print(2)' }),
        'una edición distinta del mismo archivo es legítima'
    );
});

test('wave 072: el dispatcher corta la repetición y el reset limpia el registro', () => {
    const tools = read('chatToolApproval.js', 'chatWebTools.js', 'chatTools.js');
    assert.match(tools, /if \(entry && entry\.count >= maxSame\) \{/);
    assert.match(tools, /seenCalls\.push\(\{ key: callKey, count: 1 \}\);/);
    assert.match(tools, /const maxSame = effectful \? 2 : 1;/);
    assert.match(tools, /NO vuelvas a llamarla\. Continúa con el siguiente paso/);
    assert.match(read('chatMessages.js'), /_turnToolCalls = \[\];/);
    assert.match(read('chatToolFollowUp.js'), /NO las repitas con los mismos argumentos/);
});

test('wave 082: la clave incluye el comando (dos exec distintos no colisionan)', () => {
    const key = (a, c) =>
        vm.runInContext(`turnToolCallKey(${JSON.stringify(a)}, ${JSON.stringify(c)})`, sandbox);
    assert.notEqual(
        key('exec', { command: 'python3 -m venv .venv' }),
        key('exec', { command: '.venv/bin/pip install pdfplumber' }),
        'cada comando es una llamada distinta'
    );
    assert.notEqual(key('search', { query: 'a' }), key('search', { query: 'b' }));
    assert.notEqual(key('glob', { pattern: '*.js' }), key('glob', { pattern: '*.ts' }));
});

test('wave 082: tres exec distintos se ejecutan; sólo se bloquea el repetido', () => {
    const el = () => ({
        style: {},
        classList: { add() {}, remove() {} },
        appendChild() {},
        querySelector: () => null,
        removeAttribute() {},
        setAttribute() {},
        children: []
    });
    const messages = el();
    const posted = [];
    const sb = {
        console,
        acquireVsCodeApi: () => ({ postMessage: (m) => posted.push(m) }),
        document: {
            getElementById: (id) => (id === 'messages' ? messages : null),
            createElement: el,
            addEventListener() {},
            body: { contains: () => true }
        },
        window: { addEventListener() {} },
        setTimeout: (fn) => {
            fn();
            return 0;
        },
        clearTimeout() {},
        _toolPermissionMode: 'auto',
        _toolApprovalTimeout: 0,
        _pendingApproval: false,
        _readFileTimer: null,
        _turnToolResults: [],
        _lastUserPrompt: 'prepara el entorno',
        queueToolFeedback: () => {},
        flushToolBatch: () => {}
    };
    vm.createContext(sb);
    for (const f of [
        'chatUtils.js',
        'chatToolParser.js',
        'chatToolApproval.js',
        'chatWebTools.js',
        'chatTools.js'
    ]) {
        vm.runInContext(fs.readFileSync(path.join(root, 'media', f), 'utf8'), sb);
    }
    const dispatch = (cmd) =>
        vm.runInContext(`dispatchToolCalls([{action:'exec', command:${JSON.stringify(cmd)}, args:[]}])`, sb);
    dispatch('python3 -m venv .venv');
    dispatch('.venv/bin/pip install pdfplumber');
    dispatch('python3 -c "print(1)"');
    assert.equal(posted.filter((m) => m.type === 'toolExec').length, 3, 'los tres corren');
    dispatch('python3 -m venv .venv');
    dispatch('python3 -m venv .venv');
    dispatch('python3 -m venv .venv');
    // Se permite UN reintento del que falló (wave 081), no más.
    assert.equal(
        posted.filter((m) => m.type === 'toolExec').length,
        4,
        'un reintento del repetido, y después se corta'
    );
    dispatch('python3 -m venv .venv');
    assert.equal(posted.filter((m) => m.type === 'toolExec').length, 4, 'el tercer intento ya no corre');
});

test('wave 087: al segundo bloqueo se corta el turno (no realimenta el bucle)', () => {
    const el = () => ({
        style: {},
        classList: { add() {}, remove() {} },
        appendChild() {},
        querySelector: () => null,
        removeAttribute() {},
        setAttribute() {},
        children: []
    });
    const messages = el();
    const posted = [];
    const nudges = [];
    const sb = {
        console,
        acquireVsCodeApi: () => ({ postMessage: (m) => posted.push(m) }),
        document: {
            getElementById: (id) => (id === 'messages' ? messages : null),
            createElement: el,
            addEventListener() {},
            body: { contains: () => true }
        },
        window: { addEventListener() {} },
        setTimeout: (fn) => {
            fn();
            return 0;
        },
        clearTimeout() {},
        _toolPermissionMode: 'auto',
        _toolApprovalTimeout: 0,
        _pendingApproval: false,
        _readFileTimer: null,
        _turnToolResults: [],
        _readFilesBatch: [],
        _lastUserPrompt: 'instala pdfplumber',
        queueToolFeedback: (label, content) => nudges.push({ label, content }),
        flushToolBatch: () => {}
    };
    vm.createContext(sb);
    for (const f of [
        'chatUtils.js',
        'chatToolParser.js',
        'chatToolApproval.js',
        'chatWebTools.js',
        'chatTools.js'
    ]) {
        vm.runInContext(fs.readFileSync(path.join(root, 'media', f), 'utf8'), sb);
    }
    const run = () =>
        vm.runInContext(
            `dispatchToolCalls([{action:'exec', command:'python3 -m pip install pdfplumber', args:[]}])`,
            sb
        );
    run(); // 1ª: corre
    run(); // 2ª: reintento permitido (wave 081)
    run(); // 3ª: primer bloqueo → aviso al modelo
    assert.equal(posted.filter((m) => m.type === 'toolExec').length, 2, 'sólo dos ejecuciones');
    assert.equal(nudges.length, 1, 'el primer bloqueo sí avisa');
    run(); // 4ª: segundo bloqueo → se corta
    assert.equal(nudges.length, 1, 'el segundo bloqueo NO realimenta');
    assert.equal(posted.filter((m) => m.type === 'toolExec').length, 2);
});

test('wave 089: dos tools en un batch se ejecutan en orden (no en paralelo)', () => {
    const el = () => ({
        style: {},
        classList: { add() {}, remove() {} },
        appendChild() {},
        querySelector: () => null,
        removeAttribute() {},
        setAttribute() {},
        children: []
    });
    const messages = el();
    const posted = [];
    const sb = {
        console,
        acquireVsCodeApi: () => ({ postMessage: (m) => posted.push(m) }),
        document: {
            getElementById: (id) => (id === 'messages' ? messages : null),
            createElement: el,
            addEventListener() {},
            body: { contains: () => true }
        },
        window: { addEventListener() {} },
        // timers inertes: el fusible de 60s no debe liberar la cola
        setTimeout: () => 0,
        clearTimeout() {},
        _toolPermissionMode: 'auto',
        _toolApprovalTimeout: 0,
        _pendingApproval: false,
        _readFileTimer: null,
        _turnToolResults: [],
        _readFilesBatch: [],
        _lastUserPrompt: 'prepara el entorno',
        queueToolFeedback: () => {},
        flushToolBatch: () => {}
    };
    vm.createContext(sb);
    for (const f of [
        'chatUtils.js',
        'chatToolParser.js',
        'chatToolApproval.js',
        'chatWebTools.js',
        'chatTools.js'
    ]) {
        vm.runInContext(fs.readFileSync(path.join(root, 'media', f), 'utf8'), sb);
        if ((f === 'chatToolApproval.js', 'chatWebTools.js', 'chatTools.js')) {
            vm.runInContext(
                `function resumeToolQueue(){ if (typeof _toolSeqBusy!=='undefined'){ _toolSeqBusy=false; runNextQueuedTool(); } }`,
                sb
            );
        }
    }
    vm.runInContext(
        `dispatchToolCalls([
            {action:'exec', command:'python3 -m venv .venv', args:[]},
            {action:'exec', command:'.venv/bin/pip install pdfplumber', args:[]}
        ])`,
        sb
    );
    assert.equal(posted.filter((m) => m.type === 'toolExec').length, 1, 'sólo el primero arranca');
    assert.match(String(posted[0].command), /python3/);
    // simula el resultado del primero
    vm.runInContext('resumeToolQueue()', sb);
    const execs = posted.filter((m) => m.type === 'toolExec');
    assert.equal(execs.length, 2, 'el segundo arranca recién con el resultado del primero');
    assert.match(String(execs[1].command), /\.venv\/bin\/pip/);
});
