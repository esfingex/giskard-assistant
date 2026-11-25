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
            new Promise((r) => {
                const mid = ++id;
                pending.set(mid, r);
                ws.send(JSON.stringify({ id: mid, method, params }));
            });
        await new Promise((r) => ws.addEventListener('open', r));
        const probe = await send('Runtime.evaluate', {
            expression: `!!(document.querySelector('#active-frame')&&document.querySelector('#active-frame').contentDocument&&document.querySelector('#active-frame').contentDocument.getElementById('prompt'))`,
            returnByValue: true
        });
        if (probe.result?.result?.value === true) return { ws, send };
        ws.close();
    }
    throw new Error('no encontré el webview del chat');
}

const conn = await connectToChat();
const ev = async (expr) => {
    const res = await conn.send('Runtime.evaluate', {
        expression: `(()=>{const d=document.querySelector('#active-frame').contentDocument;${expr}})()`,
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
const clickApprove = async () => {
    const rect = JSON.parse(
        await ev(
            `const els=[...d.querySelectorAll('button')].filter(b=>b.textContent.trim()==='Aprobar'&&b.offsetParent!==null);const el=els[els.length-1];if(!el)return 'null';const r=el.getBoundingClientRect();return JSON.stringify({x:r.x+r.width/2,y:r.y+r.height/2})`
        )
    );
    if (!rect || rect.x === undefined) return false;
    await clickAt(rect.x, rect.y);
    return true;
};
const sendPrompt = async (text) => {
    await ev(`document.getElementById('prompt').focus(); 'ok'`);
    await conn.send('Input.insertText', { text });
    await sleep(250);
    const rect = JSON.parse(
        await ev(
            `const b=d.getElementById('send-btn');const r=b.getBoundingClientRect();return JSON.stringify({x:r.x+r.width/2,y:r.y+r.height/2})`
        )
    );
    await clickAt(rect.x, rect.y);
};

async function cleanWorkspace() {
    for (const entry of scenario.clean || []) {
        await fs.rm(path.join(workspace, entry), { recursive: true, force: true }).catch(() => {});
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

const logFile = await newestLog(flag('log'));
await fs.mkdir(reportDir, { recursive: true });
const reports = [];

for (let run = 1; run <= runs; run++) {
    const startedAt = new Date();
    const t0 = Date.now();
    const events = [];
    const steps = [];

    await cleanWorkspace();
    const logStart = (await fs.stat(logFile).catch(() => ({ size: 0 }))).size;
    await ev(`document.getElementById('clear-ctx-btn').click(); 'ok'`);
    await sleep(900);
    await sendPrompt(String(scenario.prompt));
    steps.push({ t: 0, action: 'prompt', ok: true, detail: String(scenario.prompt).slice(0, 80) });

    let approvals = 0;
    let idle = 0;
    let sawCard = false;
    for (let i = 0; i < 80; i++) {
        await sleep(1200);
        if (await clickApprove()) {
            approvals++;
            sawCard = true;
            idle = 0;
            steps.push({ t: Date.now() - t0, action: 'approve', ok: true });
            await sleep(1500);
            continue;
        }
        const gen = await ev('!!(_subTabs&&_subTabs[0]&&_subTabs[0].isGenerating)');
        const queue = await ev('(typeof _toolCallQueue!=="undefined"?_toolCallQueue.length:0)');
        if (!gen && Number(queue) === 0) {
            idle++;
            if (idle >= 3) break;
        } else idle = 0;
        if (sawCard && !gen && Number(queue) === 0 && idle >= 1 && approvals > 0) break;
    }

    const { text: logText } = await readLogTail(logFile, logStart);
    for (const line of logText.split('\n').filter(Boolean)) events.push(line);

    const arts = await artifactReport();
    const body = String(await ev('document.body.innerText')).replace(/\s+/g, ' ');
    const failures = [];
    if (!sawCard) failures.push('nunca apareció una tarjeta de aprobación');
    for (const exp of scenario.expect || []) {
        if (exp.file) {
            const a = arts[exp.file];
            if (!a || !a.exists) failures.push(`falta ${exp.file}`);
            else if (exp.minBytes && a.bytes < exp.minBytes)
                failures.push(`${exp.file} tiene ${a.bytes} bytes (< ${exp.minBytes})`);
        }
        if (exp.text && !body.includes(exp.text)) failures.push(`el chat no contiene "${exp.text}"`);
    }
    if (!events.some((l) => /stream end/.test(l)) && !events.some((l) => /stream start/.test(l)))
        failures.push('no hubo stream (posible caída silenciosa)');

    const lastEvent = events[events.length - 1] || '(sin eventos)';
    const report = {
        scenario: scenario.name || path.basename(scenarioPath),
        run,
        startedAt: startedAt.toISOString(),
        durationMs: Date.now() - t0,
        approvals,
        verdict: failures.length === 0 ? 'PASS' : 'FAIL',
        failures,
        lastEvent,
        artifacts: arts,
        steps,
        events
    };
    reports.push(report);
    const file = path.join(
        reportDir,
        `${startedAt.toISOString().replace(/[:.]/g, '-')}-run${run}.json`
    );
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
const summaryFile = path.join(
    reportDir,
    `summary-${new Date().toISOString().replace(/[:.]/g, '-')}.json`
);
await fs.writeFile(summaryFile, JSON.stringify(summary, null, 2) + '\n', 'utf8');
console.log(`\n${ok}/${runs} PASS · reportes en ${reportDir}`);
process.exit(ok === runs ? 0 : 1);
