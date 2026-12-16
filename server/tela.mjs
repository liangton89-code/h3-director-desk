// tela 客户端：探活 / 拉起 daemon / 提交渲染任务并轮询取片 / 释放显存。
// 出片链路，只服务 H3 视频（预览 / 生产）。
// 0.5.19 起老的阻塞式 POST /render 已判弃用，改走 /v1/videos：提交拿 job id → 轮询 → 下载 /content。
// 轮询与下载都用裸 http（fetch/undici 自带超时和缓冲策略，不适合长时间取流）。
import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { probeSize, runFfmpeg } from "./ffmpeg.mjs";
import { DATA_DIR, ROOT } from "./store.mjs";

const LOG_DIR = path.join(DATA_DIR, "tela");
const LOG_FILE = path.join(LOG_DIR, "serve.log");
// tela 0.5.x 起要在 %TEMP% 下建 tela_serve_<pid>_<rand> 暂存目录，本机 Temp 被安全软件挡着，
// 直接 Access denied 让 daemon 起完就退（0.5.3 HUD 打出 ready 之后才炸）。把 daemon 的 TEMP/TMP
// 指到项目数据目录，草稿文件本来也该落在自己这儿，顺带不污染系统盘。
const TMP_DIR = path.join(LOG_DIR, "tmp");

/** tela 只认 17k+5 的帧数 */
const FRAME_STEPS = [5, 22, 39, 56, 73, 90, 124, 141, 243, 362, 481, 597];

function savedConfig() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, ".tela", "config.json"), "utf8")) || {};
  } catch {
    return {};
  }
}

export function resolveConfig() {
  const saved = savedConfig();
  return {
    base: (process.env.TELA_URL || "http://127.0.0.1:8765").replace(/\/+$/, ""),
    exe: process.env.TELA_EXE || path.join(ROOT, ".tela", "bin", "tela.exe"),
    modelsDir: process.env.TELA_MODELS || path.join(ROOT, ".tela", "models"),
    // 默认用本机的 int8_convrot 权重；NVFP4 已装在 .tela/models，但实测不快（见 .tela/bench-results.md）
    checkpoint: process.env.TELA_CHECKPOINT || saved.checkpoint || "minimax_h3_ref2va_pruned_int8_convrot.safetensors",
    /**
     * tela 的 LoRA 写法：file[:strength[:fold|branch|ref]]。
     * fold 比 branch 快约 12%（branch 会关掉 quant_norm / swiglu_quant 两条快路径，实测 5.2 s 片 177 s vs 193 s）；
     * 但预量化 checkpoint（NVFP4/INT4）只接受 branch，换成那几个权重时要用 TELA_LORA 覆盖成 :1.0:branch。
     */
    lora: process.env.TELA_LORA || saved.lora || "pika_h3_flex_ref2va_v1_bf16.safetensors:1.0",
    // 0.5.19 的 auto 预算在这张 16 GB 卡上只算到 14119 MiB，少驻留 4 块、DiT 从 184 s 涨到 407 s；
    // 显式给 16gb 后 resident 29/50、dit 184 s（同配方 141 帧实测）。其它卡用 TELA_VRAM_BUDGET 覆盖。
    vramBudget: process.env.TELA_VRAM_BUDGET || saved.vramBudget || "16gb"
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

/** 正在进行的 http 请求（提交 / 轮询 / 下载），取消时直接掐断，不然 promise 会一直挂着 */
let inflight = null;
/** 当前 tela 任务 id：/v1/videos 支持 DELETE，取消时顺手让它别再算了 */
let activeJob = null;
/** 取消/切模式时置上：ensureServe 的冷启动轮询、render 的入口都会看它 */
let aborted = false;

/** 掐掉在飞的请求 + 删掉任务 + 叫停冷启动轮询：上层立刻拿到错误，队列就能往下走 */
export function cancelRender() {
  aborted = true;
  const had = Boolean(inflight || activeJob);
  if (activeJob) {
    const jobId = activeJob;
    activeJob = null;
    fetch(`${resolveConfig().base}/v1/videos/${jobId}`, { method: "DELETE" }).catch(() => {});
  }
  if (inflight) {
    try {
      inflight.destroy(new Error("已取消"));
    } catch {
      /* 已经断了 */
    }
    inflight = null;
  }
  return had;
}

/** 掐掉 daemon（/render 是同步调用、没有取消接口，只能杀进程；下一次出片会自动重启） */
export async function killDaemon() {
  // 不走 exec（会先起一个 cmd.exe，Windows 上容易闪黑框），直接 spawn taskkill + windowsHide
  await new Promise((resolve) => {
    const child = spawn("taskkill", ["/IM", "tela.exe", "/F"], { windowsHide: true, stdio: "ignore" });
    child.once("error", () => resolve());
    child.once("close", () => resolve());
  });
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
 * 确保 daemon 在跑：没跑就用配置里的权重拉起一个后台进程，等 /health 报 ready。
 * 工作台重启/关窗口时后台渲染不跟着死由 unref + 独立隐藏控制台保证；
 * 不能再加 detached：Windows 上 DETACHED_PROCESS 会忽略 CREATE_NO_WINDOW，控制台程序会自己弹出黑框。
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
  await fsp.mkdir(TMP_DIR, { recursive: true });
  // 日志是追加写：只认本次 spawn 之后新写的那截，否则上一轮的历史报错会被当成这一轮
  const logFrom = await fsp.stat(LOG_FILE).then((s) => s.size).catch(() => 0);
  const out = fs.openSync(LOG_FILE, "a");
  // 只传真正要用的那个 LoRA：0.5.x 里再塞一个 "--lora none" 占位会让成品明显发虚、人物缺失
  // （同种子 A/B 实测：带 none 占位 SSIM 0.71 vs 不带 0.84，且 5.9 s 片体积 5.6 MB vs 4.6 MB）
  const args = [
    "serve",
    "--models", cfg.modelsDir,
    "--checkpoint", cfg.checkpoint,
    "--listen", cfg.base.replace(/^https?:\/\//, "")
  ];
  if (cfg.lora && cfg.lora !== "none") args.push("--lora", cfg.lora);
  if (cfg.vramBudget && cfg.vramBudget !== "auto") args.push("--vram-budget", cfg.vramBudget);
  // 0.5.19 在高分辨率（三视图这类 6MP+）会开 spill 会话，默认落在 %USERPROFILE%\\.cache\\h3\\spill，
  // 那个目录在本机是拒绝访问的，不给 --spill-dir 就直接 500。缓存根也一并指回项目内。
  args.push("--spill-dir", path.join(TMP_DIR, "spill"));
  fs.mkdirSync(path.join(TMP_DIR, "spill"), { recursive: true });
  fs.mkdirSync(path.join(TMP_DIR, "cache"), { recursive: true });
  const child = spawn(cfg.exe, args, {
    windowsHide: true,
    stdio: ["ignore", out, out],
    env: { ...process.env, TEMP: TMP_DIR, TMP: TMP_DIR, TELA_CACHE: path.join(TMP_DIR, "cache") }
  });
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
 * 一次渲染：照 /v1/videos 契约提交任务，轮询到出片，再把 /content 写到 body.out。
 * 参考图只能是 base64 data URI（HTTP 上不收本机路径），这里替调用方读文件并编码。
 * 默认 45 分钟上限：够 60 s 的长片子，又不至于真挂死。
 */
export async function render(body, { timeoutMs = 45 * 60 * 1000 } = {}) {
  const cfg = resolveConfig();
  if (aborted) throw new Error("已取消");
  const started = Date.now();
  const deadline = started + timeoutMs;

  const payload = {
    prompt: String(body.prompt || ""),
    model: cfg.checkpoint,
    size: `${body.width}x${body.height}`,
    frames: body.frames
  };
  if (Number.isInteger(body.seed) && body.seed >= 0) payload.seed = body.seed;
  if (Number.isFinite(Number(body.steps))) payload.steps = Number(body.steps);
  if (Number.isFinite(Number(body.cfg))) payload.cfg = Number(body.cfg);
  if (body.sampler) payload.sampler = String(body.sampler);
  if (body.audio) payload.audio = String(body.audio);

  const refs = Array.isArray(body.refs) ? body.refs : [];
  if (refs.length) {
    payload.ref = [];
    for (const spec of refs) payload.ref.push(await stageInputAsDataUri(spec));
    const bytes = Buffer.byteLength(JSON.stringify(payload), "utf8");
    if (bytes > 40 * 1024 * 1024) {
      throw new Error(`tela 请求体 ${(bytes / 1048576).toFixed(0)} MiB 太大（参考图过多/过大），先减少参考图`);
    }
  }

  const created = await requestJson("POST", "/v1/videos", payload, 120000);
  const jobId = created?.id;
  if (!jobId) throw new Error(`tela 没返回任务号：${JSON.stringify(created).slice(0, 300)}`);
  activeJob = jobId;

  let frames = Number(created.frames) || 0;
  let lastLog = 0;
  for (;;) {
    if (aborted) throw new Error("已取消");
    if (Date.now() > deadline) {
      await requestJson("DELETE", `/v1/videos/${jobId}`, null, 5000).catch(() => {});
      throw new Error(`tela 超过 ${Math.round(timeoutMs / 60000)} 分钟没出片`);
    }
    await sleep(4000);
    const job = await requestJson("GET", `/v1/videos/${jobId}`, null, 20000);
    if (job.frames) frames = job.frames;
    if (job.status === "completed") {
      const body2 = await requestBinary("GET", `/v1/videos/${jobId}/content`, 10 * 60 * 1000);
      await fsp.mkdir(path.dirname(body.out), { recursive: true });
      await fsp.writeFile(body.out, body2);
      activeJob = null;
      const wallSec = +((Date.now() - started) / 1000).toFixed(1);
      return { ok: true, jobId, frames, bytes: body2.length, wallSec, wall_ms: Math.round(wallSec * 1000) };
    }
    if (job.status === "failed" || job.error) {
      activeJob = null;
      throw new Error(`tela 渲染失败：${job.error || job.status}`);
    }
    if (Date.now() - lastLog > 60000) {
      lastLog = Date.now();
      console.log(`  [tela] ${jobId} ${job.status} ${job.progress ?? 0}%`);
    }
  }
}

/**
 * 出一张静帧：/v1/images/generations 是同步接口，直接回 OpenAI 形状的 {data:[{b64_json}]}。
 * 0.5.19 起图片能力与出片共用同一套 H3 权重（/v1/models 里 capabilities.image=true）。
 */
export async function image(body, { timeoutMs = 10 * 60 * 1000 } = {}) {
  const cfg = resolveConfig();
  if (aborted) throw new Error("已取消");
  const started = Date.now();

  const payload = {
    prompt: String(body.prompt || ""),
    model: cfg.checkpoint,
    size: `${body.width}x${body.height}`
  };
  if (Number.isInteger(body.seed) && body.seed >= 0) payload.seed = body.seed;
  if (Number.isFinite(Number(body.steps)) && Number(body.steps) > 0) payload.steps = Number(body.steps);
  if (Number.isFinite(Number(body.cfg))) payload.cfg = Number(body.cfg);
  if (body.sampler) payload.sampler = String(body.sampler);

  const refs = Array.isArray(body.refs) ? body.refs : [];
  if (refs.length) {
    payload.ref = [];
    for (const spec of refs) payload.ref.push(await stageInputAsDataUri(spec));
    const bytes = Buffer.byteLength(JSON.stringify(payload), "utf8");
    if (bytes > 40 * 1024 * 1024) {
      throw new Error(`tela 请求体 ${(bytes / 1048576).toFixed(0)} MiB 太大（参考图过多/过大），先减少参考图`);
    }
  }

  const res = await requestJson("POST", "/v1/images/generations", payload, timeoutMs);
  const item = Array.isArray(res?.data) ? res.data[0] : null;
  const b64 = item?.b64_json || item?.b64 || "";
  if (!b64) throw new Error(`tela 没回图片数据：${JSON.stringify(res).slice(0, 200)}`);
  const bytes = Buffer.from(b64, "base64");
  await fsp.mkdir(path.dirname(body.out), { recursive: true });
  await fsp.writeFile(body.out, bytes);
  const wallSec = +((Date.now() - started) / 1000).toFixed(1);
  return { ok: true, bytes: bytes.length, wallSec, wall_ms: Math.round(wallSec * 1000) };
}

/** 一次 JSON 往返（提交 / 轮询 / 删除），非 2xx 抛错 */
function requestJson(method, pathname, payload, timeoutMs) {
  return new Promise((resolve, reject) => {
    const buf = payload ? Buffer.from(JSON.stringify(payload), "utf8") : null;
    const url = new URL(resolveConfig().base + pathname);
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method,
        headers: buf ? { "Content-Type": "application/json", "Content-Length": buf.length } : {}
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
            const msg = parsed?.error?.message || parsed?.error || parsed?.raw || "请求失败";
            reject(new Error(`tela ${res.statusCode}：${msg}`));
            return;
          }
          resolve(parsed);
        });
      }
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`tela ${method} ${pathname} 超时`)));
    req.on("error", reject);
    inflight = req;
    if (buf) req.write(buf);
    req.end();
  }).finally(() => {
    inflight = null;
  });
}

/** 取二进制（出片内容） */
function requestBinary(method, pathname, timeoutMs) {
  return new Promise((resolve, reject) => {
    const url = new URL(resolveConfig().base + pathname);
    const req = http.request({ hostname: url.hostname, port: url.port, path: url.pathname, method }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        if (!res.statusCode || res.statusCode >= 400) {
          reject(new Error(`tela ${res.statusCode}：取片失败`));
          return;
        }
        resolve(Buffer.concat(chunks));
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error("tela 取片超时")));
    req.on("error", reject);
    inflight = req;
    req.end();
  }).finally(() => {
    inflight = null;
  });
}

/** 参考图压到这个面积（跟 tela 命令行 `:0.92mp` 那一档对齐）：原图 15 MB 的 6MP 卡缩到 0.92MP 后是几百 KB */
const REF_TARGET_MP = 0.92e6;
const REF_SMALL_DIR = path.join(LOG_DIR, "refs-small");
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".bmp"]);

/**
 * 图片类参考先缩到约 0.92MP 再进 base64。
 * 不缩的话请求体会被原图撑爆（实测 3 张 15/17/3 MB 的 PNG → 45 MiB，撞 40 MiB 上限）。
 * 缩完的 jpg 落在 data/tela/refs-small，同一个文件重复提交时直接复用。
 */
async function shrinkImageRef(file) {
  const { width, height } = await probeSize(file);
  if (!width || !height) return null;
  const scale = Math.min(1, Math.sqrt(REF_TARGET_MP / (width * height)));
  if (scale > 0.98) return null; // 本来就不大，别多转一道掉画质
  const w = Math.max(2, Math.round((width * scale) / 2) * 2);
  const h = Math.max(2, Math.round((height * scale) / 2) * 2);
  await fsp.mkdir(REF_SMALL_DIR, { recursive: true });
  const out = path.join(REF_SMALL_DIR, `${path.basename(file)}.${w}x${h}.jpg`);
  if (!fs.existsSync(out)) {
    await runFfmpeg(["-y", "-i", file, "-vf", `scale=${w}:${h}:flags=lanczos`, "-q:v", "3", out]);
  }
  return out;
}

/** 把 `路径` 或 `路径:0.92mp` 读成 base64 data URI（HTTP 上 tela 不收本机路径） */
async function stageInputAsDataUri(spec) {
  const text = String(spec || "");
  let file = text.replace(/:\d+(?:\.\d+)?mp$/i, "");
  if (IMAGE_EXTS.has(path.extname(file).toLowerCase())) {
    file = (await shrinkImageRef(file).catch(() => null)) || file;
  }
  const ext = path.extname(file).toLowerCase();
  const mime =
    ext === ".jpg" || ext === ".jpeg"
      ? "image/jpeg"
      : ext === ".webp"
        ? "image/webp"
        : ext === ".mp4"
          ? "video/mp4"
          : ext === ".mp3"
            ? "audio/mpeg"
            : ext === ".wav"
              ? "audio/wav"
              : ext === ".m4a"
                ? "audio/mp4"
                : "image/png";
  const bytes = await fsp.readFile(file).catch(() => {
    throw new Error(`参考图读不到：${file}`);
  });
  return `data:${mime};base64,${bytes.toString("base64")}`;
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

/**
 * 超分（RelayVSR / SeedVR2）：serve 的 /v1 接口没有 upscaler，只能走本地 CLI。
 * 一张卡同时只能跑一个引擎，调用前先把 daemon 停掉让出显存。
 */
export async function upscale(srcAbs, outAbs, { scale = 2, detail, upscaler = "relayvsr", onProgress } = {}) {
  const cfg = resolveConfig();
  const suffix =
    detail === undefined || detail === null || detail === ""
      ? ""
      : `:detail=${Number(detail)}`;
  const spec = `${upscaler}:x${Number(scale) || 2}${suffix}`;
  const args = [
    "render",
    "--models", cfg.modelsDir,
    "-i", srcAbs,
    "--upscaler", spec,
    "--vram-budget", cfg.vramBudget,
    "--spill-dir", path.join(TMP_DIR, "spill"),
    "-o", outAbs
  ];
  const started = Date.now();
  await fsp.mkdir(path.dirname(outAbs), { recursive: true });
  return new Promise((resolve, reject) => {
    const child = spawn(cfg.exe, args, {
      cwd: ROOT,
      windowsHide: true,
      env: {
        ...process.env,
        TEMP: TMP_DIR,
        TMP: TMP_DIR,
        TELA_CACHE: process.env.TELA_CACHE || path.join(TMP_DIR, "cache")
      }
    });
    let tail = "";
    const eat = (chunk) => {
      const text = String(chunk);
      tail = (tail + text).slice(-4000);
      if (!onProgress) return;
      for (const line of text.split(/\r?\n/)) if (line.trim()) onProgress(line.trim());
    };
    child.stdout.on("data", eat);
    child.stderr.on("data", eat);
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error(`tela 超分退出码 ${code}：${tail.slice(-500)}`));
      const stat = fs.statSync(outAbs, { throwIfNoEntry: false });
      if (!stat) return reject(new Error("tela 超分跑完但没生成输出文件"));
      resolve({ ok: true, bytes: stat.size, wallSec: Math.round((Date.now() - started) / 100) / 10, out: outAbs });
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
