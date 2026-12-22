// 豆包直连通道：用 CDP 直接在豆包页面里输入、发送，不碰窗口、不抢焦点、不用剪贴板。
// 前提是豆包带着 --remote-debugging-port=9444 启动（ensureService() 负责这件事）。
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import http from "node:http";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { DATA_DIR } from "./store.mjs";

const CONFIG_FILE = path.join(DATA_DIR, "doubao-cdp.json");
const LOG_FILE = path.join(DATA_DIR, "out", "doubao-cdp.log");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function log(event, detail) {
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} [${event}] ${detail}\n`, "utf8");
  } catch {
    /* 日志失败不影响主流程 */
  }
}

export function config() {
  let file = {};
  try {
    file = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
  } catch {
    file = {};
  }
  return {
    port: Number(process.env.H3_DOUBAO_CDP_PORT || file.port || 9444),
    exe: file.exe || "",
    enabled: file.enabled !== false,
    autoRestart: file.autoRestart === true
  };
}

function httpJson(port, pathname, timeout = 1500) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: "127.0.0.1", port, path: pathname, timeout }, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => {
        try {
          resolve(JSON.parse(data));
        } catch (error) {
          reject(error);
        }
      });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
  });
}

export async function available() {
  const { port, enabled } = config();
  if (!enabled) return { ok: false, port, error: "豆包直连已关闭（data\\doubao-cdp.json）" };
  try {
    await httpJson(port, "/json/version", 1200);
    return { ok: true, port };
  } catch (error) {
    return { ok: false, port, error: error instanceof Error ? error.message : String(error) };
  }
}

/* ---------- 极简 WebSocket（CDP 用，无第三方依赖） ---------- */
function encodeFrame(payload) {
  const data = Buffer.from(payload, "utf8");
  const len = data.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(6);
    header[1] = 0x80 | len;
  } else if (len < 65536) {
    header = Buffer.alloc(8);
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(14);
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  header[0] = 0x81;
  const mask = crypto.randomBytes(4);
  mask.copy(header, header.length - 4);
  const masked = Buffer.alloc(len);
  for (let i = 0; i < len; i += 1) masked[i] = data[i] ^ mask[i & 3];
  return Buffer.concat([header, masked]);
}

function connect(wsUrl, { timeoutMs = 10000 } = {}) {
  const url = new URL(wsUrl);
  return new Promise((resolve, reject) => {
    const sock = net.connect(Number(url.port), url.hostname, () => {
      const key = crypto.randomBytes(16).toString("base64");
      sock.write(
        `GET ${url.pathname} HTTP/1.1\r\nHost: ${url.hostname}:${url.port}\r\n` +
          `Upgrade: websocket\r\nConnection: Upgrade\r\n` +
          `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`
      );
    });
    let handshook = false;
    let buf = Buffer.alloc(0);
    let msgId = 0;
    const pending = new Map();
    const timer = setTimeout(() => reject(new Error("CDP 连接超时")), timeoutMs);

    const onMessage = (text) => {
      let obj;
      try {
        obj = JSON.parse(text);
      } catch {
        return;
      }
      if (obj.id && pending.has(obj.id)) {
        pending.get(obj.id)(obj);
        pending.delete(obj.id);
      }
    };

    sock.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!handshook) {
        const idx = buf.indexOf("\r\n\r\n");
        if (idx < 0) return;
        const head = buf.slice(0, idx).toString();
        if (!/101/.test(head.split("\r\n")[0])) {
          clearTimeout(timer);
          reject(new Error(`CDP 握手失败：${head.split("\r\n")[0]}`));
          return;
        }
        handshook = true;
        clearTimeout(timer);
        buf = buf.slice(idx + 4);
        resolve(api);
      }
      while (buf.length >= 2) {
        const opcode = buf[0] & 0x0f;
        const masked = (buf[1] & 0x80) !== 0;
        let len = buf[1] & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          off = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          off = 10;
        }
        let maskKey = null;
        if (masked) {
          if (buf.length < off + 4) return;
          maskKey = buf.slice(off, off + 4);
          off += 4;
        }
        if (buf.length < off + len) return;
        let payload = buf.slice(off, off + len);
        if (masked) {
          const plain = Buffer.from(payload);
          for (let i = 0; i < plain.length; i += 1) plain[i] ^= maskKey[i & 3];
          payload = plain;
        }
        buf = buf.slice(off + len);
        if (opcode === 1) onMessage(payload.toString("utf8"));
        else if (opcode === 8) sock.end();
        else if (opcode === 9) sock.write(Buffer.concat([Buffer.from([0x8a, 0x80]), crypto.randomBytes(4)]));
      }
    });
    sock.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });

    const api = {
      send(method, params) {
        const id = ++msgId;
        sock.write(encodeFrame(JSON.stringify({ id, method, params: params || {} })));
        return new Promise((res, rej) => {
          pending.set(id, res);
          setTimeout(() => {
            if (pending.has(id)) {
              pending.delete(id);
              rej(new Error(`CDP 调用超时：${method}`));
            }
          }, 120000);
        });
      },
      async eval(expression, timeout = 60000) {
        const r = await api.send("Runtime.evaluate", {
          expression,
          returnByValue: true,
          awaitPromise: true,
          timeout,
          userGesture: true
        });
        if (r.result && r.result.exceptionDetails) {
          throw new Error(r.result.exceptionDetails.exception?.description || "页面脚本异常");
        }
        return r.result?.result?.value;
      },
      close() {
        try {
          sock.end();
        } catch {
          /* 已断开 */
        }
      }
    };
  });
}

async function pageTarget() {
  const { port } = config();
  const list = await httpJson(port, "/json/list", 3000);
  const pages = (Array.isArray(list) ? list : []).filter((t) => t.type === "page");
  return (
    pages.find((t) => t.url.includes("doubao-chat")) ||
    pages.find((t) => t.url.includes("chat")) ||
    pages[0] ||
    null
  );
}

const EDITOR_JS = `(()=>{const eds=[...document.querySelectorAll('[contenteditable="true"]')].filter(e=>{const r=e.getBoundingClientRect();return r.width>120&&r.height>20});const ed=eds[eds.length-1];if(!ed)return '';const r=ed.getBoundingClientRect();return JSON.stringify({x:Math.round(r.x+r.width/2),y:Math.round(r.y+Math.min(r.height/2,20)),cls:String(ed.className).slice(0,40)})})()`;
const EDITOR_TEXT_JS = `(()=>{const eds=[...document.querySelectorAll('[contenteditable="true"]')].filter(e=>{const r=e.getBoundingClientRect();return r.width>120&&r.height>20});const ed=eds[eds.length-1];return ed?ed.innerText.replace(/\\s+$/,''):''})()`;
// 聚焦 + 全选现有内容（随后 insertText 会整体替换）
const PREPARE_JS = `(()=>{const eds=[...document.querySelectorAll('[contenteditable="true"]')].filter(e=>{const r=e.getBoundingClientRect();return r.width>120&&r.height>20});const ed=eds[eds.length-1];if(!ed)return false;ed.focus();const range=document.createRange();range.selectNodeContents(ed);const sel=window.getSelection();sel.removeAllRanges();sel.addRange(range);return document.activeElement===ed})()`;

async function click(api, x, y) {
  await api.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await api.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
  await api.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
}

async function key(api, { key: k, code, vk, text }) {
  const base = { key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
  await api.send("Input.dispatchKeyEvent", { type: "keyDown", ...base, text: text || "" });
  await api.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
}

/** 把一段文字打进豆包输入框并发送，全程不激活窗口 */
export async function send(text) {
  const body = String(text || "");
  if (!body.trim()) throw new Error("内容为空");
  const target = await pageTarget();
  if (!target) throw new Error("豆包页面未就绪");
  const api = await connect(target.webSocketDebuggerUrl);
  try {
    await api.send("Runtime.enable");
    await api.send("Page.enable");
    // 输入框可能还没渲染完，给它一点时间
    let box = "";
    for (let i = 0; i < 20 && !box; i += 1) {
      box = (await api.eval(EDITOR_JS)) || "";
      if (!box) await sleep(250);
    }
    if (!box) throw new Error("没找到豆包输入框");
    // 聚焦输入框并全选旧草稿（纯页面内操作，不需要窗口在前台）
    const prepped = await api.eval(PREPARE_JS);
    if (!prepped) throw new Error("没能聚焦豆包输入框");
    // 分段写入：execCommand('insertText') 走的是浏览器输入通道，ProseMirror 能正常收到
    for (let pos = 0; pos < body.length; pos += 1500) {
      const chunk = body.slice(pos, pos + 1500);
      const ok = await api.eval(`(()=>{try{return document.execCommand('insertText',false,${JSON.stringify(chunk)})}catch(e){return false}})()`);
      if (!ok) throw new Error("往输入框写内容失败");
      await sleep(30);
    }
    // 校验输入框内容
    const expect = body.replace(/\s+/g, " ").trim();
    let got = "";
    for (let i = 0; i < 40; i += 1) {
      got = (await api.eval(EDITOR_TEXT_JS)).replace(/\s+/g, " ").trim();
      if (got.length >= expect.length * 0.98) break;
      await sleep(150);
    }
    if (!got) throw new Error("内容没进输入框");
    // 回车发送
    await key(api, { key: "Enter", code: "Enter", vk: 13, text: "\r" });
    let cleared = false;
    for (let i = 0; i < 40; i += 1) {
      await sleep(150);
      const now = await api.eval(EDITOR_TEXT_JS);
      if (!now || !now.trim()) {
        cleared = true;
        break;
      }
    }
    if (!cleared) {
      // 回车没发出去：找发送按钮点一下
      const clicked = await api.eval(
        `(()=>{const b=[...document.querySelectorAll('button,[role="button"]')].filter(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&/send|发送/i.test(String(e.className)+e.getAttribute('data-testid')+e.getAttribute('aria-label'))});const t=b[b.length-1];if(!t)return '';const r=t.getBoundingClientRect();return JSON.stringify({x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)})})()`
      );
      if (!clicked) throw new Error("内容已输入但没发出去（没找到发送按钮）");
      const sp = JSON.parse(clicked);
      await click(api, sp.x, sp.y);
      await sleep(600);
      const now = await api.eval(EDITOR_TEXT_JS);
      if (now && now.trim()) throw new Error("内容已输入但发送失败");
    }
    log("send", `ok chars=${body.length}`);
    return { ok: true, via: "cdp", chars: body.length, typed: got.length };
  } finally {
    api.close();
  }
}

function findExe() {
  const { exe } = config();
  const candidates = [exe, "D:\\Doubao\\app\\Doubao.exe", path.join(process.env.LOCALAPPDATA || "", "Doubao", "app", "Doubao.exe")];
  for (const one of candidates) {
    if (one && fs.existsSync(one)) return one;
  }
  return "";
}

function run(cmd, args) {
  return new Promise((resolve) => {
    const ps = spawn(cmd, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    ps.stdout.on("data", (c) => (out += c.toString("utf8")));
    ps.stderr.on("data", (c) => (out += c.toString("utf8")));
    ps.on("close", () => resolve(out));
    ps.on("error", () => resolve(""));
  });
}

/**
 * 让豆包以「可直连」的方式跑起来：带调试口重启一次，之后面板就能像调 OpenTV 一样调它。
 * 豆包原本没带调试口启动时才会重启；已在跑且带口时直接返回。
 */
export async function ensureService({ timeoutMs = 90000 } = {}) {
  const now = await available();
  if (now.ok) return { ok: true, port: now.port, restarted: false };
  const exe = findExe();
  if (!exe) return { ok: false, error: "找不到豆包安装路径" };
  const { port } = config();
  log("restart", `exe=${exe} port=${port}`);
  // 先礼后兵：taskkill 不带 /F 会请求窗口自行关闭
  await run("taskkill", ["/IM", "Doubao.exe"]);
  await sleep(2500);
  const alive = await run("tasklist", ["/FI", "IMAGENAME eq Doubao.exe", "/NH"]);
  if (/Doubao\.exe/i.test(alive)) {
    await run("taskkill", ["/IM", "Doubao.exe", "/F"]);
    await sleep(2000);
  }
  const child = spawn(exe, [`--remote-debugging-port=${port}`], { detached: true, stdio: "ignore", windowsHide: false });
  child.unref();
  const started = Date.now();
  for (;;) {
    await sleep(1500);
    const probe = await available();
    if (probe.ok) {
      log("restart", "ok");
      return { ok: true, port: probe.port, restarted: true };
    }
    if (Date.now() - started > timeoutMs) {
      log("restart", `fail ${probe.error || ""}`);
      return { ok: false, error: `豆包重启后仍未开调试口（${probe.error || "未知原因"}）` };
    }
  }
}

/** 面板自检用 */
export async function status() {
  const cfg = config();
  const probe = await available();
  return { ...cfg, ok: probe.ok, error: probe.error || "" };
}
