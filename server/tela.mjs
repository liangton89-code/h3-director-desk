// tela 客户端：探活 / 拉起 daemon / 同步渲染 / 释放显存。
// 与 comfy.mjs 并列的第二条出片链路，只服务 H3 视频（预览 / 生产）。
// tela 没有队列和进度，/render 是一个阻塞到出片的 HTTP 请求，所以这里所有渲染都用裸 http
// （node 原生 fetch 的 undici 默认 300s bodyTimeout，会把长片子直接掐断）。
import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { DATA_DIR, ROOT } from "./store.mjs";

const LOG_DIR = path.join(DATA_DIR, "tela");
const LOG_FILE = path.join(LOG_DIR, "serve.log");

/** tela 只认 17k+5 的帧数 */
const FRAME_STEPS = [5, 22, 39, 56, 73, 90, 124, 141, 243, 362, 481, 597];

export function resolveConfig() {
  return {
    base: (process.env.TELA_URL || "http://127.0.0.1:8765").replace(/\/+$/, ""),
    exe: process.env.TELA_EXE || path.join(ROOT, ".tela", "bin", "tela.exe"),
    modelsDir: process.env.TELA_MODELS || path.join(ROOT, ".tela", "models"),
    // 默认用 ComfyUI 那边已有的 int8_convrot 权重；NVFP4 已装在 .tela/models，但实测不快（见 .tela/bench-results.md）
    checkpoint: process.env.TELA_CHECKPOINT || "minimax_h3_ref2va_pruned_int8_convrot.safetensors",
    /**
     * tela 的 LoRA 写法：file[:strength[:fold|branch|ref]]。
     * fold 比 branch 快约 12%（branch 会关掉 quant_norm / swiglu_quant 两条快路径，实测 5.2 s 片 177 s vs 193 s）；
     * 但预量化 checkpoint（NVFP4/INT4）只接受 branch，换成那几个权重时要用 TELA_LORA 覆盖成 :1.0:branch。
     */
    lora: process.env.TELA_LORA || "pika_h3_flex_ref2va_v1_bf16.safetensors:1.0",
    vramBudget: process.env.TELA_VRAM_BUDGET || "auto"
  };
}

/** 把「秒」换成 tela 认可的帧数档位（向上取最近的 17k+5） */
export function framesFor(seconds, fps = 24) {
  const want = Math.max(5, Math.round(Number(seconds) * fps) || 73);
  // 取「最近」的档位而不是「不小于」：243 与 362 之间跨度很大，向上取整会让 12 s 的镜头出成 15.1 s
  let best = FRAME_STEPS[0];
  for (const n of FRAME_STEPS) {
    if (Math.abs(n - want) < Math.abs(best - want)) best = n;
  }
  return best;
}

/**
 * 按项目的画幅（"16:9"）算出一对 32 的倍数的宽高，面积贴近 mp 兆像素。
 * 不能用 size:"0.92mp" —— 那是「跟随第一张参考图的比例」，角色卡是方图时出片就成正方形（3-2 就是这么翻的）。
 */
export function sizeFor(aspect, mp = 0.97) {
  const m = /^(\d+(?:\.\d+)?)\s*[:x/]\s*(\d+(?:\.\d+)?)$/.exec(String(aspect || "16:9"));
  const ratio = m ? Number(m[1]) / Number(m[2]) : 16 / 9;
  const target = mp * 1e6;
  let best = null;
  for (let h = 512; h <= 1408; h += 32) {
    const w = Math.max(32, Math.round((h * ratio) / 32) * 32);
    if (w > 2048) continue;
    const areaErr = Math.abs(w * h - target) / target;
    const ratioErr = Math.abs(w / h - ratio) / ratio;
    const score = areaErr + ratioErr * 4;
    if (!best || score < best.score) best = { score, width: w, height: h };
  }
  return { width: best.width, height: best.height };
}

async function shortJson(url, timeoutMs, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { raw: text };
    }
    if (!res.ok) throw new Error(`tela ${res.status}：${data?.error || data?.raw || res.statusText}`);
    return data;
  } finally {
    clearTimeout(timer);
  }
}

export async function status() {
  const cfg = resolveConfig();
  try {
    const health = await shortJson(`${cfg.base}/health`, 3000);
    return {
      ok: true,
      base: cfg.base,
      ready: Boolean(health?.ready),
      gpu: health?.gpu || "",
      vramFreeGb: health?.vram_free_mb ? +(health.vram_free_mb / 1024).toFixed(1) : 0,
      vramTotalGb: health?.vram_total_mb ? +(health.vram_total_mb / 1024).toFixed(1) : 0,
      renders: health?.renders ?? 0,
      abi: health?.abi_version ?? null,
      models: cfg.modelsDir,
      checkpoint: cfg.checkpoint
    };
  } catch (error) {
    return { ok: false, base: cfg.base, error: String(error?.message || error) };
  }
}

/** 释放 daemon 占着的显存（不退出进程，下次渲染约 0.5 s 恢复） */
export async function free() {
  return shortJson(`${resolveConfig().base}/free`, 10000).catch(() => null);
}

/** 正在等回复的 /render 请求（取消时直接掐断，不然 promise 会一直挂着占住队列） */
let inflight = null;
/** 取消/切模式时置上：ensureServe 的冷启动轮询、render 的入口都会看它 */
let aborted = false;

/** 掐掉正在等待的 /render 请求 + 叫停冷启动轮询：连接一断，上层立刻拿到错误，队列就能往下走 */
export function cancelRender() {
  aborted = true;
  if (!inflight) return false;
  try {
    inflight.destroy(new Error("已取消"));
  } catch {
    /* 已经断了 */
  }
  inflight = null;
  return true;
}

/** 掐掉 daemon（/render 是同步调用、没有取消接口，只能杀进程；下一次出片会自动重启） */
export async function killDaemon() {
  const { exec } = await import("node:child_process");
  await new Promise((resolve) => exec("taskkill /IM tela.exe /F", () => resolve()));
  return true;
}

/**
 * 后台预热：只把 daemon 拉起来（权重读进显存），不等第一条片子。
 * 切到 tela 模式时调它，用户写提示词的那几十秒里它就把冷启动跑完了。
 */
export function warm() {
  ensureServe()
    .then((info) => console.log(`  [tela] 预热完成（${info.gpu || "gpu"}，ready）`))
    .catch((error) => console.log(`  [tela] 预热失败：${String(error?.message || error)}`));
}

/**
 * 确保 daemon 在跑：没跑就用配置里的权重拉起一个 detached 进程，等 /health 报 ready。
 * detached 是为了工作台重启/关窗口时后台渲染不跟着死。
 */
export async function ensureServe({ timeoutMs = 180000 } = {}) {
  // 并发保护：预热和第一条出片可能同时调到这里，两个都 spawn 就会起两个 daemon，
  // 各占 19.5 GB 内存，把宿主内存吃干净 → tela 退化成低驻留流式（慢 3 倍）。只留一个在飞。
  if (!serveLock) {
    serveLock = ensureServeOnce({ timeoutMs }).finally(() => {
      serveLock = null;
    });
  }
  return serveLock;
}

let serveLock = null;

async function ensureServeOnce({ timeoutMs }) {
  const cfg = resolveConfig();
  aborted = false;
  const alive = await status();
  if (alive.ok && alive.ready) return alive;
  if (!fs.existsSync(cfg.exe)) throw new Error(`找不到 tela 可执行文件：${cfg.exe}（先跑一次 .tela 里的下载脚本）`);
  if (!fs.existsSync(cfg.modelsDir)) throw new Error(`找不到权重目录：${cfg.modelsDir}`);

  await fsp.mkdir(LOG_DIR, { recursive: true });
  // 日志是追加写：只认本次 spawn 之后新写的那截，否则上一轮的历史报错会被当成这一轮
  const logFrom = await fsp.stat(LOG_FILE).then((s) => s.size).catch(() => 0);
  const out = fs.openSync(LOG_FILE, "a");
  const args = [
    "serve",
    "--models", cfg.modelsDir,
    "--checkpoint", cfg.checkpoint,
    "--listen", cfg.base.replace(/^https?:\/\//, ""),
    "--lora", "none"
  ];
  if (cfg.lora && cfg.lora !== "none") args.push("--lora", cfg.lora);
  const child = spawn(cfg.exe, args, { detached: true, windowsHide: true, stdio: ["ignore", out, out] });
  child.unref();
  fs.closeSync(out);

  const started = Date.now();
  const readNewLog = () =>
    fsp
      .readFile(LOG_FILE, "utf8")
      .then((text) => text.slice(logFrom))
      .catch(() => "");
  while (Date.now() - started < timeoutMs) {
    await sleep(2000);
    if (aborted) throw new Error("已取消");
    const now = await status();
    if (now.ok && now.ready) return now;
    // daemon 直接挂了（权重缺失/被占用/文件损坏）就别干等满 180s，把原因原样抛出去
    const fresh = await readNewLog();
    if (/ready_s=/.test(fresh)) continue; // 已经起来了，只是 /health 还没转 ready
    const fatal = fresh.split(/\r?\n/).filter(Boolean).reverse().find((line) => /(cannot open|no such file|invalid|panic)/i.test(line)) || "";
    if (fatal) throw new Error(`tela 起不来：${fatal.replace(/^tela: /, "")}`);
  }
  const tail = await readNewLog().then((t) => t.split(/\r?\n/).filter(Boolean).slice(-12).join("\n"));
  throw new Error(`tela 起不来（${Math.round(timeoutMs / 1000)}s 内 /health 没 ready）。日志尾部：\n${tail}`);
}

/**
 * 一次同步渲染。body 直接照 tela 的 /render 契约写（refs 必须是本机绝对路径）。
 * 默认 45 分钟上限：够 60 s 的长片子，又不至于真挂死。
 */
export async function render(body, { timeoutMs = 45 * 60 * 1000 } = {}) {
  const cfg = resolveConfig();
  if (aborted) throw new Error("已取消");
  const payload = Buffer.from(JSON.stringify(body), "utf8");
  if (payload.length > 16 * 1024 * 1024) throw new Error("tela 请求体超过 16 MiB（提示词或 refs 太长）");

  const url = new URL(`${cfg.base}/render`);
  const started = Date.now();
  const data = await new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: "POST",
        headers: { "Content-Type": "application/json", "Content-Length": payload.length }
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let parsed = null;
          try {
            parsed = text ? JSON.parse(text) : null;
          } catch {
            parsed = { raw: text.slice(0, 500) };
          }
          if (!res.statusCode || res.statusCode >= 400) {
            reject(new Error(`tela ${res.statusCode}：${parsed?.error || parsed?.raw || "渲染失败"}`));
            return;
          }
          resolve(parsed);
        });
      }
    );
    // 不设 socket 超时：渲染本身就是几分钟到几十分钟的事，超时交给上层 timeoutMs
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`tela 超过 ${Math.round(timeoutMs / 60000)} 分钟没返回`)));
    req.on("error", reject);
    inflight = req;
    req.end(payload);
  }).finally(() => {
    inflight = null;
  });

  if (!data?.ok) throw new Error(`tela 渲染失败：${data?.error || JSON.stringify(data).slice(0, 300)}`);
  return { ...data, wallSec: +((Date.now() - started) / 1000).toFixed(1) };
}

/**
 * 把前端传上来的 buffer 落到本机临时文件，返回 tela 要的 `路径` 或 `路径:尺寸` 形式。
 * tela 只吃本机绝对路径，没有上传接口。
 */
export async function stageInput(buffer, fileName, { size = "" } = {}) {
  const dir = path.join(LOG_DIR, "refs");
  await fsp.mkdir(dir, { recursive: true });
  const safe = String(fileName || "ref.bin").replace(/[^\w.\-]+/g, "_");
  const abs = path.join(dir, `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}_${safe}`);
  await fsp.writeFile(abs, buffer);
  return size ? `${abs}:${size}` : abs;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
