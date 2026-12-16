// 直调 tools.mjs 的 agent（豆包）每次调用只报到一次；这里由第一次调用拉起的常驻进程持续报到，
// 让工作台在 90 秒离线线之后仍显示在线。豆包退出超过约 2 分钟后自动退出。
import path from "node:path";
import fsp from "node:fs/promises";
import { execFileSync } from "node:child_process";

const [, , nameArg, toolsArg, dataDirArg, initialBase] = process.argv;
const name = nameArg || "外部 agent";
const tools = Number(toolsArg) || 0;
const dataDir = dataDirArg || path.resolve("data");
const lockFile = path.join(dataDir, `cli-heartbeat-${encodeURIComponent(name)}.json`);

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
async function readLock() {
  try {
    return JSON.parse(await fsp.readFile(lockFile, "utf8"));
  } catch {
    return null;
  }
}
async function writeLock() {
  await fsp.writeFile(lockFile, JSON.stringify({ pid: process.pid, name, startedAt: Date.now() }), "utf8");
}

const existing = await readLock();
if (existing && existing.name === name && alive(Number(existing.pid))) process.exit(0);
await writeLock();

function watchProcessRunning() {
  // 目前只有豆包走这条直调通道；其它调用方不做退出判断
  if (name !== "豆包") return true;
  try {
    const out = execFileSync("tasklist", ["/FI", "IMAGENAME eq Doubao.exe", "/NH"], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 5000
    });
    return /Doubao\.exe/i.test(out);
  } catch {
    return true;
  }
}

let miss = 0;
async function tick() {
  const lock = await readLock();
  if (lock && Number(lock.pid) !== process.pid) process.exit(0); // 被新进程接管
  let base = "";
  try {
    base = (await fsp.readFile(path.join(dataDir, "workbench-url.txt"), "utf8")).trim();
  } catch {
    /* 工作台还没写地址 */
  }
  if (!base) base = String(initialBase || "").trim();
  base = base.replace(/\/+$/, "");
  if (base) {
    try {
      await fetch(`${base}/api/agent/beat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key: `cli-${name}`, name, tools }),
        signal: AbortSignal.timeout(1500)
      });
    } catch {
      /* 工作台没开也不退出，等它重新写地址 */
    }
  }
  if (watchProcessRunning()) miss = 0;
  else if (++miss >= 4) {
    const cur = await readLock();
    if (cur && Number(cur.pid) === process.pid) await fsp.rm(lockFile, { force: true });
    process.exit(0);
  }
}

await tick();
setInterval(tick, 20000);
