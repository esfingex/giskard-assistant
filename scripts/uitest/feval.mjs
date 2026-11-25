// Evalúa dentro del #active-frame del webview (donde corre el chat).
//   node feval.mjs <match> <expresión> [contextId]
// SHOW_CTX=1 imprime los contextos disponibles.
const [, , match, expression, ctxArg] = process.argv;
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
const contexts = [];
ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.method === 'Runtime.executionContextCreated') contexts.push(m.params.context);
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
await send('Runtime.enable');
await new Promise((r) => setTimeout(r, 400));
if (process.env.SHOW_CTX)
    console.error(
        JSON.stringify(
            contexts.map((c) => ({ id: c.id, origin: c.origin, frame: c.auxData?.frameId })),
            null,
            1
        )
    );
const wantId = ctxArg ? Number(ctxArg) : null;
const pick = wantId
    ? contexts.find((c) => c.id === wantId) || contexts[contexts.length - 1]
    : contexts[contexts.length - 1];
const res = await send('Runtime.evaluate', {
    expression,
    contextId: pick.id,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true
});
if (res.result?.exceptionDetails)
    console.error('EXC', JSON.stringify(res.result.exceptionDetails).slice(0, 500));
console.log(JSON.stringify(res.result?.result?.value ?? res.result?.result, null, 1));
ws.close();
