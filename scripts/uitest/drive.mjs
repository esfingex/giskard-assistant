// Maneja el chat real: manda prompts y hace clics trusted por CDP.
//   node drive.mjs <target> send "<prompt>"
//   node drive.mjs <target> click-text "Aprobar"
//   node drive.mjs <target> click "<selector css>"
//   node drive.mjs <target> eval "<js>"
const [, , match, mode, payload] = process.argv;
const port = process.env.CDP_PORT || 9222;
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const t = list.find((x) => x.type === 'iframe' && x.url.includes(match));
if (!t) {
    console.error('target no encontrado', match);
    process.exit(2);
}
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

const ev = async (expression) => {
    const res = await send('Runtime.evaluate', {
        expression: `(()=>{const d=document.querySelector('#active-frame').contentDocument;${expression}})()`,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true
    });
    if (res.result?.exceptionDetails)
        console.error('EXC', JSON.stringify(res.result.exceptionDetails).slice(0, 400));
    return res.result?.result?.value;
};
const clickAt = async (x, y) => {
    for (const type of ['mousePressed', 'mouseReleased'])
        await send('Input.dispatchMouseEvent', {
            type,
            x,
            y,
            button: 'left',
            clickCount: 1,
            buttons: type === 'mousePressed' ? 1 : 0
        });
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (mode === 'send') {
    await ev(`const p=d.getElementById('prompt');p.focus();return 'ok'`);
    await send('Input.insertText', { text: payload });
    await sleep(300);
    const rect = JSON.parse(
        await ev(
            `const b=d.getElementById('send-btn');const r=b.getBoundingClientRect();return JSON.stringify({x:r.x+r.width/2,y:r.y+r.height/2,dis:b.disabled})`
        )
    );
    console.log('send-btn', rect);
    await clickAt(rect.x, rect.y);
} else if (mode === 'click-text') {
    const rect = JSON.parse(
        await ev(
            `const els=[...d.querySelectorAll('button,a,div[role=button],span[role=button]')].filter(e=>(e.textContent||'').trim()===${JSON.stringify(
                payload
            )} && e.offsetParent!==null);const el=els[els.length-1];if(!el)return 'null';el.scrollIntoView({block:'center'});const r=el.getBoundingClientRect();if(r.top<0||r.bottom>window.innerHeight)return 'null';return JSON.stringify({x:r.x+r.width/2,y:r.y+r.height/2,txt:(el.textContent||'').trim().slice(0,40)})`
        )
    );
    console.log('click', rect);
    if (rect && rect.x !== undefined) await clickAt(rect.x, rect.y);
} else if (mode === 'click') {
    const rect = JSON.parse(
        await ev(
            `const el=[...d.querySelectorAll('${payload}')][0];if(!el)return 'null';const r=el.getBoundingClientRect();return JSON.stringify({x:r.x+r.width/2,y:r.y+r.height/2,txt:(el.textContent||'').trim().slice(0,60)})`
        )
    );
    console.log('click', rect);
    if (rect && rect.x !== undefined) await clickAt(rect.x, rect.y);
} else if (mode === 'eval') {
    console.log(await ev(payload));
}
await sleep(500);
ws.close();
