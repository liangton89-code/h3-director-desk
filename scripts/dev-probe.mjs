// 临时诊断脚本：用 CDP 抓浏览器控制台报错（排查黑屏）
import { spawn } from "node:child_process";
import fs from "node:fs";

const CHROME = "C:\\Users\\Administrator\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 9333;
const URL = process.argv[2] || "http://127.0.0.1:8787/";
const profile = "D:\\director\\.smoke4\\cdp";
fs.rmSync(profile, { recursive: true, force: true });

const child = spawn(CHROME, [
  "--headless=new",
  "--disable-gpu",
  "--no-sandbox",
  "--no-first-run",
  `--window-size=${process.env.PROBE_SIZE || "1600,1000"}`,
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profile}`,
  "about:blank"
], { stdio: "ignore" });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function listTargets() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const list = await res.json();
      const page = list.find((t) => t.type === "page");
      if (page) return page;
    } catch {}
    await sleep(250);
  }
  throw new Error("拿不到 CDP 目标");
}

const page = await listTargets();
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const send = (method, params = {}) => ws.send(JSON.stringify({ id: ++id, method, params }));

const logs = [];
ws.addEventListener("open", () => {
  send("Runtime.enable");
  send("Log.enable");
  send("Page.enable");
  send("Network.enable");
  setTimeout(() => send("Page.navigate", { url: URL }), 300);
});

ws.addEventListener("message", (ev) => {
  const msg = JSON.parse(ev.data);
  const p = msg.params || {};
  if (msg.method === "Runtime.exceptionThrown") {
    const d = p.exceptionDetails || {};
    logs.push(`[异常] ${d.text} ${d.exception?.description || ""} @${d.url || ""}:${d.lineNumber}`);
  } else if (msg.method === "Runtime.consoleAPICalled") {
    const text = (p.args || []).map((a) => a.value ?? a.description ?? a.type).join(" ");
    if (p.type === "error" || p.type === "warning" || /error/i.test(text)) logs.push(`[console.${p.type}] ${text.slice(0, 400)}`);
  } else if (msg.method === "Log.entryAdded") {
    logs.push(`[log.${p.entry.level}] ${String(p.entry.text).slice(0, 400)} ${p.entry.url || ""}`);
  } else if (msg.method === "Network.loadingFailed") {
    logs.push(`[请求失败] ${p.errorText} ${p.type}`);
  }
});

await sleep(6000);
const clickFile = process.env.PROBE_CLICK_FILE;
const clickExpr = clickFile
  ? (await import("node:fs/promises")).readFile(clickFile, "utf8")
  : null;
const clickCode = clickFile ? await clickExpr : process.env.PROBE_CLICK;
if (clickCode) {
  const cid = ++id;
  ws.send(
    JSON.stringify({
      id: cid,
      method: "Runtime.evaluate",
      params: { expression: clickCode, returnByValue: true, awaitPromise: true }
    })
  );
  const clickResult = await new Promise((resolve) => {
    const t = setTimeout(() => resolve("（操作超时）"), 45000);
    const onMsg = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id !== cid) return;
      clearTimeout(t);
      ws.removeEventListener("message", onMsg);
      const r = m.result?.result;
      resolve(String(r?.value ?? m.result?.exceptionDetails?.exception?.description ?? "（空）"));
    };
    ws.addEventListener("message", onMsg);
  });
  console.log("=== 操作结果 ===");
  console.log(clickResult.slice(0, 2000));
  await sleep(1500);
}
await sleep(3000);
let bodyText = "";
const evalId = ++id;
try {
  ws.send(
    JSON.stringify({
      id: evalId,
      method: "Runtime.evaluate",
      params: { expression: "document.body.innerText.slice(0,400)", returnByValue: true }
    })
  );
  bodyText = await new Promise((resolve) => {
    const t = setTimeout(() => resolve("（取不到）"), 4000);
    const onMsg = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id !== evalId) return;
      clearTimeout(t);
      ws.removeEventListener("message", onMsg);
      resolve(String(m.result?.result?.value ?? "（空）"));
    };
    ws.addEventListener("message", onMsg);
  });
} catch {}
console.log("=== 页面文字 ===");
console.log(bodyText.replace(/\s+/g, " ").slice(0, 400));
console.log("=== 采集到的问题 ===");
console.log(logs.length ? logs.slice(0, 40).join("\n") : "（无）");

const shotPath = process.env.PROBE_SHOT;
if (shotPath) {
  const sid = ++id;
  const data = await new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), 8000);
    const onMsg = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id !== sid) return;
      clearTimeout(t);
      ws.removeEventListener("message", onMsg);
      resolve(m.result?.data || null);
    };
    ws.addEventListener("message", onMsg);
    ws.send(JSON.stringify({ id: sid, method: "Page.captureScreenshot", params: { format: "png" } }));
  });
  if (data) {
    fs.writeFileSync(shotPath, Buffer.from(data, "base64"));
    console.log("=== 截图 ===", shotPath);
  } else {
    console.log("=== 截图失败 ===");
  }
}
ws.close();
child.kill();
