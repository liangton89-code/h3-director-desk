// node cdp-key.mjs Escape
const PORT = Number(process.env.CDP_PORT || 9333);
const key = process.argv[2] || 'Escape';
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = list.find((t) => t.type === 'page' && !/tauri\.localhost/.test(t.url));
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0;
const w = new Map();
ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.id && w.has(m.id)) { w.get(m.id)(m); w.delete(m.id); } });
const send = (method, params) => new Promise((res) => { const id = ++seq; w.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
const codes = { Escape: 27, Enter: 13 };
await send('Input.dispatchKeyEvent', { type: 'keyDown', key, windowsVirtualKeyCode: codes[key] || 0, nativeVirtualKeyCode: codes[key] || 0 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key, windowsVirtualKeyCode: codes[key] || 0, nativeVirtualKeyCode: codes[key] || 0 });
const r = await send('Runtime.evaluate', { expression: `JSON.stringify({lightbox: !!document.querySelector('.otv-lightbox-backdrop'), toast: [...document.querySelectorAll('body *')].filter(d=>!d.children.length&&/已复制标题/.test(d.textContent||'')).length})`, returnByValue: true });
console.log(r.result.result.value);
ws.close();
process.exit(0);
