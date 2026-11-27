// Abre el chat como pestaña de editor usando el hook oculto del webview
// (#open-chat-panel → mensaje openChatPanel → host). No usa la paleta.
//   CDP_PORT=9224 node scripts/uitest/open-chat.mjs
const port = process.env.CDP_PORT || 9222;
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();

for (const t of list.filter((x) => x.type === 'iframe')) {
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener('open', r));
    const reply = await new Promise((resolve) => {
        ws.addEventListener('message', (ev) => {
            try {
                const m = JSON.parse(ev.data);
                if (m.id === 1) resolve(m.result?.result?.value);
            } catch {
                /* ignore */
            }
        });
        ws.send(
            JSON.stringify({
                id: 1,
                method: 'Runtime.evaluate',
                params: {
                    expression: `(()=>{const f=document.querySelector('#active-frame');const d=f&&f.contentDocument;const b=d&&d.getElementById('open-chat-panel');if(!b)return 'none';b.click();return 'ok';})()`,
                    returnByValue: true
                }
            })
        );
        setTimeout(() => resolve('timeout'), 2500);
    });
    ws.close();
    if (reply === 'ok') {
        console.log('chat panel abierto');
        process.exit(0);
    }
}
console.error('no encontré el hook open-chat-panel');
process.exit(2);
