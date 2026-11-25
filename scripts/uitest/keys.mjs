// Teclado real (CDP) al workbench: no depende de xdotool/Wayland.
//   node keys.mjs palette "<texto>" | enter | type "<texto>"
const [, , mode, text] = process.argv;
const port = process.env.CDP_PORT || 9222;
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = list.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const key = async (keyName, code, modifiers = 0, vk = 0) => {
    for (const type of ['keyDown', 'keyUp'])
        await send('Input.dispatchKeyEvent', {
            type,
            key: keyName,
            code,
            modifiers,
            windowsVirtualKeyCode: vk,
            nativeVirtualKeyCode: vk
        });
};
await send('Page.bringToFront').catch(() => {});
if (mode === 'palette') {
    await send('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: 'P',
        code: 'KeyP',
        modifiers: 10, // Ctrl+Shift
        windowsVirtualKeyCode: 80,
        nativeVirtualKeyCode: 80
    });
    await send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: 'P',
        code: 'KeyP',
        modifiers: 10,
        windowsVirtualKeyCode: 80,
        nativeVirtualKeyCode: 80
    });
    await sleep(700);
    await send('Input.insertText', { text });
    await sleep(700);
    await key('Enter', 'Enter', 0, 13);
} else if (mode === 'key') {
    // combos tipo "ctrl+shift+tab"
    const parts = String(text || '')
        .toLowerCase()
        .split('+');
    const k = parts.pop();
    let mods = 0;
    if (parts.includes('ctrl')) mods |= 2;
    if (parts.includes('alt')) mods |= 1;
    if (parts.includes('shift')) mods |= 8;
    const map = {
        tab: ['Tab', 'Tab', 9],
        escape: ['Escape', 'Escape', 27],
        enter: ['Enter', 'Enter', 13],
        pageup: ['PageUp', 'PageUp', 33],
        pagedown: ['PageDown', 'PageDown', 34]
    };
    const [key, code, vk] = map[k] || [k, k, k.toUpperCase().charCodeAt(0)];
    await send('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key,
        code,
        modifiers: mods,
        windowsVirtualKeyCode: vk,
        nativeVirtualKeyCode: vk
    });
    await send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key,
        code,
        modifiers: mods,
        windowsVirtualKeyCode: vk,
        nativeVirtualKeyCode: vk
    });
} else if (mode === 'click') {
    const x = Number(rest[0] ?? text);
    const y = Number(rest[1]);
    for (const type of ['mousePressed', 'mouseReleased'])
        await send('Input.dispatchMouseEvent', {
            type,
            x: Number.isFinite(x) ? x : 0,
            y: Number.isFinite(y) ? y : 0,
            button: 'left',
            clickCount: 1,
            buttons: type === 'mousePressed' ? 1 : 0
        });
} else if (mode === 'enter') {
    await key('Enter', 'Enter', 0, 13);
} else if (mode === 'type') {
    await send('Input.insertText', { text });
}
await sleep(300);
console.log('ok', mode);
ws.close();
