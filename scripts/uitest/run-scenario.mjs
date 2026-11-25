/**
 * Runner de escenarios de UI (CDP). Ejecuta pasos declarativos contra el chat
 * real de VS Code y verifica el resultado en disco/UI.
 *
 *   node scripts/uitest/run-scenario.mjs --scenario scripts/uitest/scenarios/venv-full-flow.json
 *
 * Requiere una ventana de VS Code lanzada con --remote-debugging-port.
 * Pasos soportados:
 *   { "send": "texto" }              → escribe el prompt y hace clic en Send
 *   { "clickText": "Aprobar" }       → clic real en un botón por texto
 *   { "wait": 2000 }                 → pausa
 *   { "expectFile": "ruta" }         → el archivo debe existir
 *   { "expectNoFile": "ruta" }       → el archivo NO debe existir
 *   { "expectText": "..." }          → el chat debe contener el texto
 */
import { promises as fs } from 'node:fs';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : fallback;
};

const scenarioPath = flag('scenario');
if (!scenarioPath) {
    console.error('falta --scenario <archivo.json>');
    process.exit(2);
}
const scenario = JSON.parse(await fs.readFile(scenarioPath, 'utf8'));
const port = Number(flag('port', process.env.CDP_PORT || 9222));
const workspace = String(scenario.workspace || '').replace(/^~/, process.env.HOME || '');
const retries = Number(scenario.retries ?? 40);
const stepDelay = Number(scenario.stepDelayMs ?? 1200);

const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function connect(target) {
    const ws = new WebSocket(target.webSocketDebuggerUrl);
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
    return { ws, send };
}

/** Elige el webview que realmente tiene el chat (no settings ni otros). */
async function pickChatTarget() {
    for (const t of list.filter((x) => x.type === 'iframe')) {
        const conn = await connect(t);
        const probe = await conn.send('Runtime.evaluate', {
            expression: `!!(document.querySelector('#active-frame')&&document.querySelector('#active-frame').contentDocument&&document.querySelector('#active-frame').contentDocument.getElementById('prompt'))`,
            returnByValue: true
        });
        if (probe.result?.result?.value === true) return conn;
        conn.ws.close();
    }
    throw new Error('no encontré el webview del chat (¿ventana con el chat abierto?)');
}

const conn = await pickChatTarget();
const ev = async (expr) => {
    const res = await conn.send('Runtime.evaluate', {
        expression: `(()=>{const d=document.querySelector('#active-frame').contentDocument;${expr}})()`,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true
    });
    if (res.result?.exceptionDetails)
        console.error('EXC', JSON.stringify(res.result.exceptionDetails).slice(0, 200));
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
const clickText = async (text) => {
    const rect = JSON.parse(
        await ev(
            `const els=[...d.querySelectorAll('button,a,div[role=button]')].filter(e=>(e.textContent||'').trim()===${JSON.stringify(
                text
            )} && e.offsetParent!==null);const el=els[els.length-1];if(!el)return 'null';const r=el.getBoundingClientRect();return JSON.stringify({x:r.x+r.width/2,y:r.y+r.height/2})`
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

const results = [];
const fail = (name, detail) => {
    results.push({ ok: false, name, detail });
    console.error(`✖ ${name}${detail ? ' :: ' + detail : ''}`);
};

for (const [i, step] of scenario.steps.entries()) {
    const name = `paso ${i + 1}: ${Object.keys(step)[0]}`;
    try {
        if (step.send) {
            await sendPrompt(String(step.send));
            results.push({ ok: true, name });
            console.log(`✔ ${name}`);
        } else if (step.clickText) {
            let clicked = false;
            for (let k = 0; k < retries; k++) {
                if (await clickText(String(step.clickText))) {
                    clicked = true;
                    break;
                }
                await sleep(stepDelay);
            }
            if (!clicked) fail(name, `no apareció el botón "${step.clickText}"`);
            else {
                results.push({ ok: true, name });
                console.log(`✔ ${name}`);
                await sleep(step.waitAfter ?? stepDelay);
            }
        } else if (step.wait) {
            await sleep(Number(step.wait));
            results.push({ ok: true, name });
            console.log(`✔ ${name}`);
        } else if (step.expectFile) {
            const target = workspace ? `${workspace}/${step.expectFile}` : String(step.expectFile);
            let ok = false;
            for (let k = 0; k < retries; k++) {
                ok = await fs
                    .access(target)
                    .then(() => true)
                    .catch(() => false);
                if (ok) break;
                await sleep(stepDelay);
            }
            if (ok) {
                results.push({ ok: true, name });
                console.log(`✔ ${name} (${target})`);
            } else fail(name, `no existe ${target}`);
        } else if (step.expectNoFile) {
            const target = workspace ? `${workspace}/${step.expectNoFile}` : String(step.expectNoFile);
            const exists = await fs
                .access(target)
                .then(() => true)
                .catch(() => false);
            if (exists) fail(name, `existe ${target}`);
            else {
                results.push({ ok: true, name });
                console.log(`✔ ${name}`);
            }
        } else if (step.expectText) {
            const text = String(step.expectText);
            let found = false;
            for (let k = 0; k < retries; k++) {
                const body = String(await ev('document.body.innerText'));
                if (body.includes(text)) {
                    found = true;
                    break;
                }
                await sleep(stepDelay);
            }
            if (found) {
                results.push({ ok: true, name });
                console.log(`✔ ${name}`);
            } else fail(name, `el chat no contiene "${text}"`);
        } else {
            fail(name, 'paso desconocido');
        }
    } catch (err) {
        fail(name, String(err && err.message));
    }
}

conn.ws.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} pasos OK`);
process.exit(failed.length === 0 ? 0 : 1);
void pathToFileURL;
