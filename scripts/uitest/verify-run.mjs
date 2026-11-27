/**
 * Verificador E2E del chat (un comando, reporte verificable).
 *
 *   node scripts/uitest/verify-run.mjs --scenario scripts/uitest/scenarios/venv-full-flow.json --runs 5
 *
 * Por cada corrida:
 *   1. limpia el workspace según `scenario.clean`
 *   2. borra el contexto del chat
 *   3. manda el prompt y aprueba las tarjetas
 *   4. recolecta eventos del log de la extensión, DOM y artefactos en disco
 *   5. escribe un reporte JSON en .planning/uitest-reports/ y lo resume
 *
 * Salida: código 0 sólo si TODAS las corridas cumplen `scenario.expect`.
 */
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : fallback;
};

const scenarioPath = flag('scenario');
if (!scenarioPath) {
    console.error('uso: --scenario <archivo.json> [--runs N] [--port 9224] [--log <ruta>]');
    process.exit(2);
}
const scenario = JSON.parse(await fs.readFile(scenarioPath, 'utf8'));
// Wave 104: `waitForVerify` es el nombre canónico; `waitForLint` queda como alias.
if (scenario.waitForVerify) scenario.waitForLint = true;
const runs = Math.max(1, Number(flag('runs', 1)));
const port = Number(flag('port', process.env.CDP_PORT || 9222));
const workspace = String(scenario.workspace || '');
const reportDir = path.resolve(
    flag('reportDir', path.join(path.dirname(scenarioPath), '..', '..', '..', '.planning', 'uitest-reports'))
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function newestLog(explicit) {
    if (explicit) return explicit;
    const base = process.env.GISKARD_LOG_ROOT || '/tmp/opencode/vscode-x11/logs';
    const found = [];
    async function walk(dir) {
        let entries = [];
        try {
            entries = await fs.readdir(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const e of entries) {
            const p = path.join(dir, e.name);
            if (e.isDirectory()) await walk(p);
            else if (/Giskard Assistant\.log$/i.test(e.name)) {
                const st = await fs.stat(p).catch(() => null);
                if (st) found.push({ p, m: st.mtimeMs });
            }
        }
    }
    await walk(base);
    found.sort((a, b) => b.m - a.m);
    return found[0]?.p || '';
}

async function readLogTail(file, fromBytes) {
    try {
        const buf = await fs.readFile(file);
        return { text: buf.subarray(fromBytes).toString('utf8'), size: buf.length };
    } catch {
        return { text: '', size: fromBytes };
    }
}

async function connectToChat() {
    let best = null;
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    for (const t of list.filter((x) => x.type === 'iframe')) {
        const ws = new WebSocket(t.webSocketDebuggerUrl);
        let id = 0;
        const pending = new Map();
        ws.addEventListener('message', (ev) => {
            const m = JSON.parse(ev.data);
            if (m.id && pending.has(m.id)) {
                pending.get(m.id)(m);
                pending.delete(m.id);
            }
        });
        const send = (method, params = {}) =>
            new Promise((resolve, reject) => {
                const mid = ++id;
                const timer = setTimeout(() => {
                    pending.delete(mid);
                    reject(new Error(`timeout CDP ${method} (${mid})`));
                }, 15000);
                pending.set(mid, (msg) => {
                    clearTimeout(timer);
                    resolve(msg);
                });
                try {
                    ws.send(JSON.stringify({ id: mid, method, params }));
                } catch (err) {
                    clearTimeout(timer);
                    pending.delete(mid);
                    reject(new Error(`socket cerrado: ${err.message}`));
                }
            });
        ws.addEventListener('close', () => {
            for (const [mid, cb] of pending) {
                cb({ __closed: true });
                pending.delete(mid);
            }
        });
        ws.addEventListener('error', () => {
            for (const [mid, cb] of pending) {
                cb({ __closed: true });
                pending.delete(mid);
            }
        });
        await new Promise((r) => ws.addEventListener('open', r));
        const probe = await send('Runtime.evaluate', {
            // 2 = visible, 1 = existe pero con tamaño 0 (panel detrás de otro)
            expression: `(()=>{const f=document.querySelector('#active-frame');if(!f||!f.contentDocument)return 0;const p=f.contentDocument.getElementById('prompt');if(!p)return 0;const r=f.getBoundingClientRect();return r.width>50&&r.height>50?2:1;})()`,
            returnByValue: true
        });
        const score = Number(probe.result?.result?.value || 0);
        // Wave 108: elegir el webview MÁS GRANDE (el panel de editor), no el
        // primero: el sidebar puede quedar 300x150 y oculto, con clicks muertos.
        const size = Number(
            (
                await send('Runtime.evaluate', {
                    expression: `(()=>{const f=document.querySelector('#active-frame');if(!f)return 0;const r=f.getBoundingClientRect();return Math.round(r.width*r.height);})()`,
                    returnByValue: true
                })
            ).result?.result?.value || 0
        );
        if (score === 2 || score === 1) {
            if (!best || size > best.size) {
                if (best) best.ws.close();
                best = { ws, send, size, visible: score === 2 };
            } else ws.close();
        } else ws.close();
    }
    if (best) return best;
    throw new Error('no encontré el webview del chat');
}

/** Pide al host que abra el panel de chat desde cualquier webview vivo. */
async function askForChatPanel() {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    for (const t of list.filter((x) => x.type === 'iframe')) {
        const ws = new WebSocket(t.webSocketDebuggerUrl);
        await new Promise((r) => ws.addEventListener('open', r));
        ws.send(
            JSON.stringify({
                id: 1,
                method: 'Runtime.evaluate',
                params: {
                    expression: `(()=>{const f=document.querySelector('#active-frame');const b=f&&f.contentDocument&&f.contentDocument.getElementById('open-chat-panel');if(!b)return false;b.click();return true;})()`,
                    returnByValue: true
                }
            })
        );
        const clicked = await new Promise((resolve) => {
            let value = null;
            ws.addEventListener('message', (ev) => {
                try {
                    const m = JSON.parse(ev.data);
                    if (m.id === 1) value = Boolean(m.result?.result?.value);
                } catch {
                    /* ignore */
                }
                resolve(value);
            });
            setTimeout(() => resolve(value), 1500);
        });
        ws.close();
        if (clicked) {
            await sleep(2500);
            return true;
        }
    }
    return false;
}

async function connectChatWithPanel() {
    for (let attempt = 0; attempt < 4; attempt++) {
        try {
            const conn = await connectToChat();
            // Un webview chico es el sidebar oculto: pedir el panel de editor.
            if (conn.size && conn.size < 120000 && attempt < 3) {
                conn.ws.close();
                await askForChatPanel();
                await sleep(2500);
                continue;
            }
            return conn;
        } catch (err) {
            if (attempt === 2) throw err;
            await askForChatPanel();
            await sleep(1500);
        }
    }
    throw new Error('no encontré el webview del chat');
}

const conn = await connectChatWithPanel();
const ev = async (expr) => {
    // Las expresiones sin sentencias necesitan `return` explícito; antes se
    // devolvía undefined y los chequeos (texto, isGenerating, cola) mentían.
    const src = /^\s*(return|const|let|var|if|for|while|switch)\b/.test(expr) ? expr : `return (${expr});`;
    const res = await conn.send('Runtime.evaluate', {
        expression: `(()=>{const d=document.querySelector('#active-frame').contentDocument;${src}})()`,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true
    });
    if (res.result?.exceptionDetails) return { __error: String(res.result.exceptionDetails.text) };
    return res.result?.result?.value;
};
const clickAt = async (x, y) => {
    for (const type of ['mousePressed', 'mouseReleased'])
        await conn.send('Input.dispatchMouseEvent', {
            type,
            x,
            y,
            button: 'left',
            clickCount: 1,
            buttons: type === 'mousePressed' ? 1 : 0
        });
};
/** Trae el chat al frente con el hook oculto (sin robar foco al operador). */
const focusChatHook = async () => {
    await ev(
        `const f=d.querySelector('#active-frame');const b=f&&f.contentDocument&&f.contentDocument.getElementById('focus-chat');if(b){b.click();return true}return false`
    ).catch(() => false);
};

const approveButtonCount = async () =>
    Number(
        await ev(
            `return [...d.querySelectorAll('button')].filter(b=>(b.textContent||'').trim()==='Aprobar'&&b.offsetParent!==null).length`
        )
    );

const clickApprove = async () => {
    const before = await approveButtonCount();
    if (!before) return false;
    const rect = JSON.parse(
        await ev(
            `const els=[...d.querySelectorAll('button')].filter(b=>(b.textContent||'').trim()==='Aprobar'&&b.offsetParent!==null);const el=els[els.length-1];if(!el)return 'null';el.scrollIntoView({block:'center'});const r=el.getBoundingClientRect();if(r.top<0||r.bottom>window.innerHeight)return 'null';return JSON.stringify({x:r.x+r.width/2,y:r.y+r.height/2})`
        )
    );
    if (!rect || rect.x === undefined) return false;
    await clickAt(rect.x, rect.y);
    await sleep(400);
    // Wave 108: sólo cuenta como aprobación si la tarjeta desapareció. Un
    // botón restaurado sin handler se clickeaba 38 veces sin aprobar nada.
    if ((await approveButtonCount()) < before) return true;
    // El chat quedó detrás del archivo que abrió write_file: traerlo y reintentar.
    await focusChatHook();
    return false;
};
const sendPrompt = async (text) => {
    // Click real en el input: da foco al webview (el .focus() del DOM no basta
    // cuando el foco del workbench está en el editor).
    const prect = JSON.parse(
        await ev(
            `const r=d.getElementById('prompt').getBoundingClientRect();return JSON.stringify({x:r.x+r.width/2,y:r.y+r.height/2})`
        )
    );
    await clickAt(prect.x, prect.y);
    await sleep(200);
    await conn.send('Input.insertText', { text });
    await sleep(250);
    // Enter en el input: mismo handler que el botón y sin depender de
    // coordenadas (el click fallaba en la 2ª/3ª pasada).
    const pressEnter = (type) =>
        conn.send('Input.dispatchKeyEvent', {
            type,
            key: 'Enter',
            code: 'Enter',
            windowsVirtualKeyCode: 13,
            nativeVirtualKeyCode: 13
        });
    await pressEnter('keyDown');
    await pressEnter('keyUp');
    await sleep(600);
    const stillThere = Number(await ev(`return d.getElementById('prompt').value.length`));
    if (stillThere > 0) {
        const rect = JSON.parse(
            await ev(
                `const b=d.getElementById('send-btn');const r=b.getBoundingClientRect();return JSON.stringify({x:r.x+r.width/2,y:r.y+r.height/2})`
            )
        );
        await clickAt(rect.x, rect.y);
    }
};

async function cleanWorkspace() {
    for (const entry of scenario.clean || []) {
        await fs.rm(path.join(workspace, entry), { recursive: true, force: true }).catch(() => {});
    }
    // Wave 100: archivos base del escenario (proyecto con un bug a corregir).
    for (const item of scenario.setup || []) {
        if (!item || !item.path) continue;
        const dest = path.join(workspace, item.path);
        await fs.mkdir(path.dirname(dest), { recursive: true }).catch(() => {});
        await fs.writeFile(dest, String(item.content ?? '')).catch(() => {});
    }
}

async function artifactReport() {
    const out = {};
    for (const exp of scenario.expect || []) {
        if (!exp.file) continue;
        const p = path.join(workspace, exp.file);
        const st = await fs.stat(p).catch(() => null);
        if (!st) {
            out[exp.file] = { exists: false };
            continue;
        }
        const buf = await fs.readFile(p).catch(() => Buffer.alloc(0));
        out[exp.file] = {
            exists: true,
            bytes: st.size,
            sha256: createHash('sha256').update(buf).digest('hex').slice(0, 16)
        };
    }
    return out;
}

let logFile = await newestLog(flag('log'));
await fs.mkdir(reportDir, { recursive: true });
const reports = [];

/** Corre los `scenario.verify` (chequeo independiente) y devuelve el detalle. */
async function runLintChecks() {
    const results = [];
    // `verify` es el nombre canónico (wave 104); `lint` se mantiene como alias.
    for (const lint of scenario.verify || scenario.lint || []) {
        const cmd = String(lint.cmd || '');
        const cargs = (lint.args || []).map(String);
        const r = await new Promise((resolve) => {
            const child = spawn(cmd, cargs, { cwd: workspace });
            let out = '';
            child.stdout.on('data', (d) => (out += d));
            child.stderr.on('data', (d) => (out += d));
            child.on('error', (err) => resolve({ code: -1, out: String(err.message) }));
            child.on('close', (code) => resolve({ code, out }));
        });
        results.push({
            label: lint.label || `${cmd} ${cargs.join(' ')}`,
            ok: r.code === 0,
            output: String(r.out || '').slice(-800)
        });
    }
    return results;
}

for (let run = 1; run <= runs; run++) {
    const startedAt = new Date();
    const t0 = Date.now();
    const events = [];
    const steps = [];

    const failures = [];
    let integrationError = '';
    let approvals = 0;
    let sawCard = false;
    let maxCards = 0;
    let logStart = 0;
    let wantedModel = '';
    try {
        await cleanWorkspace();
        logFile = await newestLog(flag('log'));
        logStart = (await fs.stat(logFile).catch(() => ({ size: 0 }))).size;
        // Chat nuevo por corrida: garantiza chatId nuevo → cassette desde turno 0.
        // (El 🗑️ no siempre cambia el id, y el proveedor seguía en el turno final.)
        await ev(
            `const b=d.getElementById('new-chat-btn'); if(b){b.click(); return 'new';} return 'no-btn';`
        );
        await sleep(1200);

        // Modelo por corrida (sin recargar): elegirlo en el picker del chat.
        wantedModel = String(flag('model', scenario.model || ''));
        if (wantedModel) {
            await ev(`const b=d.getElementById('model-picker-btn'); if(b) b.click(); 'ok'`);
            await sleep(500);
            const picked = await ev(
                `const el=[...d.querySelectorAll('[data-model]')].find(e=>e.getAttribute('data-model')===${JSON.stringify(
                    wantedModel
                )}); if(!el) return 'no'; el.click(); return 'ok';`
            );
            await sleep(600);
            const label = String(await ev(`return d.getElementById('model-picker-btn').textContent`));
            steps.push({
                t: Date.now() - t0,
                action: 'model',
                ok: picked === 'ok' && label.includes(wantedModel),
                detail: wantedModel
            });
            if (picked !== 'ok') failures.push(`no pude seleccionar el modelo ${wantedModel}`);
        }
        await sendPrompt(String(scenario.prompt));
        steps.push({ t: 0, action: 'prompt', ok: true, detail: String(scenario.prompt).slice(0, 80) });

        // Esperar el OBJETIVO (archivos + texto) con presupuesto, aprobando lo que
        // aparezca. Antes cortaba en el hueco entre una tool y la siguiente tarjeta.
        const expectedText = (scenario.expect || []).find((e) => e.text)?.text;
        const wantedFiles = (scenario.expect || []).filter((e) => e.file).map((e) => e.file);
        const deadline = Date.now() + Number(scenario.timeoutMs || 150000);
        let lastProgress = Date.now();
        let bodyNow = '';
        while (Date.now() < deadline) {
            await sleep(1000);
            const openCards = Number(
                await ev(
                    `return [...d.querySelectorAll('button')].filter(b=>(b.textContent||'').trim()==='Aprobar'&&b.offsetParent!==null).length`
                )
            );
            if (Number.isFinite(openCards) && openCards > maxCards) maxCards = openCards;
            if (await clickApprove()) {
                approvals++;
                sawCard = true;
                lastProgress = Date.now();
                steps.push({ t: Date.now() - t0, action: 'approve', ok: true });
                await sleep(1200);
                continue;
            }
            const artsNow = await artifactReport().catch(() => ({}));
            bodyNow = String((await ev('d.body.innerText').catch(() => '')) || '').replace(/\s+/g, ' ');
            const filesOk = wantedFiles.every((f) => artsNow[f]?.exists);
            const textOk = !expectedText || bodyNow.includes(expectedText);
            // `waitForLint`: el objetivo no es "el archivo existe" sino "el
            // chequeo independiente da verde" (ciclo de corrección, wave 100).
            let lintOk = true;
            if (scenario.waitForLint && filesOk && textOk) {
                lintOk = (await runLintChecks()).every((l) => l.ok);
                if (!lintOk) lastProgress = Date.now();
            }
            if (filesOk && textOk && lintOk) {
                await sleep(1500);
                break;
            }
            if (scenario.waitForLint) lastProgress = Date.now();
            if (Date.now() - lastProgress > 25000) {
                steps.push({ t: Date.now() - t0, action: 'stall', ok: false });
                break;
            }
        }
    } catch (err) {
        integrationError = String((err && err.message) || err);
    }

    const { text: logText } = await readLogTail(logFile, logStart);
    for (const line of logText.split('\n').filter(Boolean)) events.push(line);

    const arts = await artifactReport().catch(() => ({}));
    // El último mensaje se pinta después del stream: esperar el texto esperado.
    const expectedText = (scenario.expect || []).find((e) => e.text)?.text;
    let body = '';
    if (!integrationError) {
        for (let i = 0; i < 18; i++) {
            body = String((await ev('d.body.innerText').catch(() => '')) || '').replace(/\s+/g, ' ');
            if (!expectedText || body.includes(expectedText)) break;
            await sleep(700);
        }
    }
    if (integrationError) failures.push(`error de integración: ${integrationError}`);
    // Honestidad de la matriz: el modelo que realmente corrió.
    const modelUsed = (events.join('\n').match(/model=([^\s]+)/) || [])[1] || '';
    if (wantedModel && modelUsed && modelUsed !== wantedModel)
        failures.push(`corrió con ${modelUsed} en vez de ${wantedModel}`);
    if (!sawCard && scenario.requireApprovals !== false)
        failures.push('nunca apareció una tarjeta de aprobación');
    if (maxCards > 1) failures.push(`se mostraron ${maxCards} tarjetas a la vez (orden de tools roto)`);
    for (const exp of scenario.expect || []) {
        if (exp.file) {
            const a = arts[exp.file];
            if (!a || !a.exists) failures.push(`falta ${exp.file}`);
            else if (exp.minBytes && a.bytes < exp.minBytes)
                failures.push(`${exp.file} tiene ${a.bytes} bytes (< ${exp.minBytes})`);
        }
        if (exp.text && !body.includes(exp.text)) failures.push(`el chat no contiene "${exp.text}"`);
    }

    // Chequeo independiente del código (no confiamos en lo que dijo el modelo).
    const lintResults = await runLintChecks();
    for (const result of lintResults) {
        if (!result.ok) failures.push(`lint falló: ${result.label}`);
    }

    const lastEvent = events[events.length - 1] || '(sin eventos)';
    const report = {
        scenario: scenario.name || path.basename(scenarioPath),
        run,
        startedAt: startedAt.toISOString(),
        durationMs: Date.now() - t0,
        approvals,
        modelRequested: wantedModel || '',
        modelUsed,
        lint: lintResults,
        maxPendingCards: maxCards,
        verdict: failures.length === 0 ? 'PASS' : 'FAIL',
        failures,
        lastEvent,
        artifacts: arts,
        steps,
        events
    };
    reports.push(report);
    const file = path.join(reportDir, `${startedAt.toISOString().replace(/[:.]/g, '-')}-run${run}.json`);
    await fs.writeFile(file, JSON.stringify(report, null, 2) + '\n', 'utf8');
    console.log(
        `RUN ${run}: ${report.verdict} | aprobaciones=${approvals} | ${report.durationMs}ms | ` +
            Object.entries(arts)
                .map(([k, v]) => `${k}:${v.exists ? v.bytes + 'B' : 'FALTA'}`)
                .join(' ') +
            (failures.length ? `\n   ↳ ${failures.join(' | ')}\n   ↳ último evento: ${lastEvent}` : '')
    );
}

conn.ws.close();
const ok = reports.filter((r) => r.verdict === 'PASS').length;
const summary = {
    scenario: scenario.name || path.basename(scenarioPath),
    runs,
    pass: ok,
    fail: runs - ok,
    results: reports.map((r) => ({
        run: r.run,
        verdict: r.verdict,
        approvals: r.approvals,
        durationMs: r.durationMs,
        failures: r.failures,
        lastEvent: r.lastEvent,
        artifacts: r.artifacts
    }))
};
const summaryFile = path.join(reportDir, `summary-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
await fs.writeFile(summaryFile, JSON.stringify(summary, null, 2) + '\n', 'utf8');
console.log(`\n${ok}/${runs} PASS · reportes en ${reportDir}`);
process.exit(ok === runs ? 0 : 1);
