// 引擎托管：工作台起来时顺手把本机 ComfyUI 拉起来，退出时关掉它。
// 只托管进程，不改 ComfyUI 自己的代码；8188 上已经有别人起的实例就直接用它，不去抢。
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import * as comfy from "./comfy.mjs";
import { DATA_DIR, ROOT } from "./store.mjs";

// ComfyUI 装在哪：环境变量优先，其次找几个常见位置；都找不到就用第一个候选，
// 这样「引擎」这块直接报「找不到 Python」而不是整个工作台起不来。
function resolveComfyDir() {
  const candidates = [
    process.env.COMFY_DIR,
    "D:\\ComfyUI",
    path.join(ROOT, "..", "ComfyUI"),
    path.join(ROOT, "ComfyUI"),
    path.join(process.env.USERPROFILE || process.env.HOME || ROOT, "ComfyUI")
  ].filter(Boolean);
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "main.py"))) return path.resolve(dir);
  }
  return path.resolve(candidates[0]);
}

const COMFY_DIR = resolveComfyDir();
const PYTHON = process.env.COMFY_PYTHON || path.join(COMFY_DIR, "venv", "Scripts", "python.exe");
const MAIN = path.join(COMFY_DIR, "main.py");
const PORT = Number(process.env.COMFY_PORT || 8188);
const LOG_DIR = path.join(DATA_DIR, "logs");
const LOG = path.join(LOG_DIR, "comfyui.log");
const DISABLED = process.env.DIRECTOR_NO_ENGINE === "1" || process.argv.includes("--no-engine");

let child = null;
let owner = null; // "self" = 我们自己起的；"external" = 8188 上本来就有
let starting = null;
let lastError = "";

// 引擎模式（一张卡一次只跑一个引擎）："comfy" | "tela"。落盘一份，
// 这样前端没带 engine 的请求也能按当前模式走，不会默认跳回 ComfyUI。
const MODE_FILE = path.join(DATA_DIR, "engine-mode.json");
let mode = "comfy";

/** 读回上次的模式（服务重启后沿用）。 */
export async function loadMode() {
  try {
    const raw = JSON.parse(await fs.promises.readFile(MODE_FILE, "utf8"));
    mode = raw?.mode === "tela" ? "tela" : "comfy";
  } catch {
    mode = "comfy";
  }
  return mode;
}

export function getMode() {
  return mode;
}

export async function setMode(next) {
  mode = next === "tela" ? "tela" : "comfy";
  await fs.promises.writeFile(MODE_FILE, JSON.stringify({ mode, at: new Date().toISOString() })).catch(() => {});
  return mode;
}

/** 等引擎能应答 /system_stats，最多等 timeoutMs。 */
async function waitReady(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const info = await comfy.status();
    if (info.ok) return true;
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  return false;
}

function log(message) {
  console.log(`[engine] ${message}`);
}

export async function status() {
  const info = await comfy.status();
  const managed = Boolean(child) && child.exitCode === null;
  return {
    ok: info.ok,
    managed,
    owner: info.ok ? (managed ? "self" : "external") : null,
    pid: managed ? child.pid : null,
    starting: Boolean(starting),
    disabled: DISABLED,
    dir: COMFY_DIR,
    python: PYTHON,
    port: PORT,
    log: LOG,
    gpu: info.gpu || "",
    vramTotalGb: info.vramTotalGb || 0,
    vramFreeGb: info.vramFreeGb || 0,
    error: info.ok ? "" : lastError || info.error || "引擎没应答"
  };
}

/** 确保引擎在跑：已在跑就用，没在跑就自己起一个。 */
export async function ensure() {
  if (DISABLED) return status();
  const info = await comfy.status();
  if (info.ok) {
    owner = owner || "external";
    return status();
  }
  if (starting) {
    await starting;
    return status();
  }
  if (!fs.existsSync(PYTHON)) {
    lastError = `找不到 Python：${PYTHON}`;
    return status();
  }
  if (!fs.existsSync(MAIN)) {
    lastError = `找不到 ComfyUI 入口：${MAIN}`;
    return status();
  }

  await fs.promises.mkdir(LOG_DIR, { recursive: true });

  // 起两次：第一次如果因为端口还没释放就退了（ComfyUI 关得慢），隔一秒再试一次
  for (let attempt = 0; attempt < 2; attempt += 1) {
    // spawn 的 stdio 只收真实 fd，写流此时还没 open（fd 为 null），所以用 openSync 拿 fd
    const fd = fs.openSync(LOG, "a");
    fs.writeSync(fd, `\n=== ${new Date().toISOString()} 工作台拉起引擎（第 ${attempt + 1} 次） ===\n`);
    child = spawn(PYTHON, [MAIN, "--listen", "127.0.0.1", "--port", String(PORT)], {
      cwd: COMFY_DIR,
      windowsHide: true,
      stdio: ["ignore", fd, fd]
    });
    fs.closeSync(fd);
    child.on("exit", (code, signal) => {
      log(`引擎进程退出 code=${code} signal=${signal}`);
      if (code !== 0 && code !== null) lastError = `引擎进程退出（code=${code}），看一眼日志`;
      child = null;
      owner = null;
    });
    child.on("error", (error) => {
      lastError = `拉起引擎失败：${error.message}`;
      log(lastError);
      child = null;
      owner = null;
    });
    log(`引擎已拉起 pid=${child.pid}，等它就绪…`);

    starting = waitReady(90000)
      .then((ready) => {
        if (ready) {
          lastError = "";
          log("引擎就绪");
        }
      })
      .finally(() => {
        starting = null;
      });
    await starting;

    const after = await comfy.status();
    if (after.ok) {
      owner = "self";
      return status();
    }
    lastError = "引擎 90 秒没就绪，看一眼日志";
    log(`${lastError}（第 ${attempt + 1} 次）`);
    // 进程还在但不应答，就不重试了；进程已经退了才重试（多半是端口还没释放）
    if (child) {
      child.kill();
      child = null;
      owner = null;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  return status();
}

/** 等 8188 彻底不应答（ComfyUI 关得慢，不然接着 start 会撞端口）。 */
async function waitDown(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const info = await comfy.status();
    if (!info.ok) return true;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  return false;
}

/** 只关我们自己起的引擎，别人起的不动。 */
export async function stop() {
  if (!child) return status();
  log(`关掉引擎 pid=${child.pid}`);
  child.kill();
  for (let i = 0; i < 40; i += 1) {
    if (!child) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  child = null;
  owner = null;
  const down = await waitDown(15000);
  if (!down) lastError = "引擎进程退了但 8188 还在应答，可能有别的实例占着端口";
  return status();
}

/** 不管是自己起的还是外部已有实例，都要把 8188 停干净（切引擎模式用）。 */
export async function stopAny() {
  await stop();
  const info = await comfy.status();
  if (!info.ok) return status();
  await killByPort(PORT);
  child = null;
  owner = null;
  await waitDown(20000);
  lastError = "";
  return status();
}

/** Windows 上按端口找 PID 再杀（外部实例没有 child 句柄，只能这么停）。 */
async function killByPort(port) {
  const { exec } = await import("node:child_process");
  const pids = await new Promise((resolve) => {
    exec(`netstat -ano | findstr :${port}`, { timeout: 8000 }, (error, stdout) => {
      if (error) return resolve([]);
      const set = new Set();
      for (const line of String(stdout).split(/\r?\n/)) {
        const hit = /LISTENING\s+(\d+)\s*$/.exec(line.trim());
        if (hit) set.add(hit[1]);
      }
      resolve([...set]);
    });
  });
  for (const pid of pids) {
    log(`停外部实例 pid=${pid}`);
    await new Promise((resolve) => exec(`taskkill /PID ${pid} /F /T`, () => resolve()));
  }
}

/** 进程退出时收尾，避免留下孤儿。 */
export function shutdown() {
  if (!child) return;
  try {
    child.kill();
  } catch {
    /* 已经没了 */
  }
  child = null;
}

export const ENGINE_INFO = { dir: COMFY_DIR, python: PYTHON, log: LOG, port: PORT, disabled: DISABLED };
