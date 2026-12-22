// 真实双击：node cdp-dblclick.mjs <x> <y>
const PORT = Number(process.env.CDP_PORT || 9333);
const x = Number(process.argv[2]);
const y = Number(process.argv[3]);
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = list.find((t) => t.type === 'page' && !/tauri\.localhost/.test(t.url));
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0;
const waiting = new Map();
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
});
const send = (method, params) => new Promise((res) => {
  const id = ++seq; waiting.set(id, res);
  ws.send(JSON.stringify({ id, method, params }));
});

const ev = (type, clickCount, buttons) => send('Input.dispatchMouseEvent', {
  type, x, y, button: 'left', buttons, clickCount,
});
await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
await ev('mousePressed', 1, 1);
await ev('mouseReleased', 1, 0);
await ev('mousePressed', 2, 1);
await ev('mouseReleased', 2, 0);
await new Promise((r) => setTimeout(r, 250));

const probe = await send('Runtime.evaluate', {
  expression: `(()=>{
    const toast=[...document.querySelectorAll('body *')].filter(d=>!d.children.length&&/已复制标题|Title copied/.test(d.textContent||'')).map(d=>d.textContent.trim());
    const hit=document.elementFromPoint(${x},${y});
    return JSON.stringify({toast, hit: hit? hit.tagName+'.'+String(hit.className).slice(0,50):null});
  })()`,
  returnByValue: true,
});
console.log(probe.result.result.value);
ws.close();
process.exit(0);
