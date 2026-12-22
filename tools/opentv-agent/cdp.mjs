// 用法: node cdp.mjs <表达式文件> [--json]
// 通过 CDP 在 OpenTV 渲染进程里执行 JS（需以 --remote-debugging-port=9333 启动 OpenTV）
import fs from 'node:fs';

const PORT = Number(process.env.CDP_PORT || 9333);
const exprFile = process.argv[2];
if (!exprFile) {
  console.error('用法: node cdp.mjs <expr.js>');
  process.exit(1);
}
let code = fs.readFileSync(exprFile, 'utf8');

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = list.find((t) => t.type === 'page' && !/tauri\.localhost/.test(t.url));
if (!page) {
  console.error('找不到 OpenTV 页面目标；现有目标: ' + list.map((t) => t.url).join(' | '));
  process.exit(2);
}

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.addEventListener('open', res, { once: true });
  ws.addEventListener('error', rej, { once: true });
});

let seq = 0;
const waiting = new Map();
ws.addEventListener('message', (ev) => {
  let m;
  try { m = JSON.parse(ev.data); } catch { return; }
  if (m.id && waiting.has(m.id)) {
    const { res } = waiting.get(m.id);
    waiting.delete(m.id);
    res(m);
  }
});

function send(method, params) {
  const id = ++seq;
  return new Promise((res) => {
    waiting.set(id, { res });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

const wrapped = `(async()=>{${code}})()`;
const r = await send('Runtime.evaluate', {
  expression: wrapped,
  awaitPromise: true,
  returnByValue: true,
  userGesture: true,
  allowUnsafeEvalBlockedByCSP: true,
});

if (r.error) {
  console.error('CDP 错误: ' + JSON.stringify(r.error));
  process.exit(3);
}
const out = r.result?.result;
if (r.result?.exceptionDetails) {
  console.error('页面异常: ' + JSON.stringify(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text));
  process.exit(4);
}
const v = out?.value;
console.log(typeof v === 'string' ? v : JSON.stringify(v ?? null, null, 2));
ws.close();
process.exit(0);
