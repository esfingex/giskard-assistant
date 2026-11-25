// Cliente CDP mínimo: evalúa una expresión en el target que matchee <match>
// (por título o URL) y la imprime. Usa CDP_PORT (default 9222).
//   node cdp.mjs <match> <expresión>
const [, , match, exprRaw] = process.argv;
const expr = exprRaw ?? '1';
const port = process.env.CDP_PORT || 9222;
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const candidates = list.filter(
    (t) =>
        (t.type === 'page' || t.type === 'iframe') &&
        (t.title.includes(match) || t.url.includes(match))
);
if (!candidates.length) {
    console.error(
        'no target for',
        match,
        '\n',
        list.map((t) => `${t.type}|${t.title}|${t.url}`).join('\n')
    );
    process.exit(2);
}
const target = candidates[0];
const ws = new WebSocket(target.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
    }
});
function send(method, params = {}) {
    return new Promise((resolve) => {
        const mid = ++id;
        pending.set(mid, resolve);
        ws.send(JSON.stringify({ id: mid, method, params }));
    });
}
await new Promise((r) => ws.addEventListener('open', r));
const res = await send('Runtime.evaluate', {
    expression: expr,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true
});
const out = res.result;
if (out?.exceptionDetails) console.error('EXCEPTION', JSON.stringify(out.exceptionDetails).slice(0, 800));
console.log(JSON.stringify(out?.result?.value ?? out?.result, null, 1));
ws.close();
