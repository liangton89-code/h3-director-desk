// tela 客户端：探活 / 拉起 daemon / 提交渲染任务并轮询取片 / 释放显存。
// 出片链路，只服务 H3 视频（预览 / 生产）。
// 0.5.19 起老的阻塞式 POST /render 已判弃用，改走 /v1/videos：提交拿 job id → 轮询 → 下载 /content。
// 轮询与下载都用裸 http（fetch/undici 自带超时和缓冲策略，不适合长时间取流）。
import { spawn } from "node:child_process";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { probeDuration, probeHasAudio, probeSize, runFfmpeg } from "./ffmpeg.mjs";
import { DATA_DIR, ROOT } from "./store.mjs";

const LOG_DIR = path.join(DATA_DIR, "tela");
const LOG_FILE = path.join(LOG_DIR, "serve.log");
// tela 0.5.x 起要在 %TEMP% 下建 tela_serve_<pid>_<rand> 暂存目录，本机 Temp 被安全软件挡着，
// 直接 Access denied 让 daemon 起完就退（0.5.3 HUD 打出 ready 之后才炸）。把 daemon 的 TEMP/TMP
// 指到项目数据目录，草稿文件本来也该落在自己这儿，顺带不污染系统盘。
const TMP_DIR = path.join(LOG_DIR, "tmp");

/** tela 只认 17k+5 的帧数 */
const FRAME_STEPS = [5, 22, 39, 56, 73, 90, 124, 141, 243, 362, 481, 597];

/**
 * 运行配置落在哪：TELA_CONFIG 显式指定 > 引擎 exe 旁边的 .tela/config.json > 安装目录下的 .tela/config.json。
 * 安装版 ROOT 是 resources/app，而权重、工作区都在 D:\director\.tela；只认 ROOT 会读不到用户改过的配置，
 * 静默落回代码默认（FL2VA + 无 LoRA + 4 步 lcm = 欠去噪），表象就是画面糊、帧间发飘。
 */
function configFile() {
  const explicit = process.env.TELA_CONFIG;
  if (explicit) return path.resolve(explicit);
  const exe = process.env.TELA_EXE || process.env.TELA_EXE_PATH;
  if (exe) {
    const beside = path.join(path.dirname(path.resolve(exe)), "..", "config.json");
    if (fs.existsSync(beside)) return beside;
  }
  return path.join(ROOT, ".tela", "config.json");
}

function savedConfig() {
  try {
    return JSON.parse(fs.readFileSync(configFile(), "utf8")) || {};
  } catch {
    return {};
  }
}

/**
 * 本机 tela.exe 的版本号（进程内缓存）。
 * 用途：新开关是跟着版本加的，老引擎碰到不认识的参数会直接起不来，所以传之前先对一下版本。
 */
let exeVersionCache = null;
export function exeVersion() {
  if (exeVersionCache !== null) return exeVersionCache;
  try {
    const out = execFileSync(resolveConfig().exe, ["--version"], {
      encoding: "utf8",
      timeout: 15000,
      windowsHide: true
    });
    const m = String(out).match(/(\d+)\.(\d+)\.(\d+)/);
    exeVersionCache = m ? `${m[1]}.${m[2]}.${m[3]}` : "";
  } catch {
    exeVersionCache = "";
  }
  return exeVersionCache;
}

/** 本机版本是否 ≥ 传入版本；读不到版本号时一律按「不确定」返回 false，宁可不传参数 */
export function atLeast(version) {
  const cur = exeVersion();
  if (!cur) return false;
  const a = cur.split(".").map(Number);
  const b = String(version).split(".").map(Number);
  for (let i = 0; i < 3; i += 1) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return true;
}

export function resolveConfig() {
  const saved = savedConfig();
  return {
    base: (process.env.TELA_URL || "http://127.0.0.1:8765").replace(/\/+$/, ""),
    exe: process.env.TELA_EXE || path.join(ROOT, ".tela", "bin", "tela.exe"),
    modelsDir: process.env.TELA_MODELS || path.join(ROOT, ".tela", "models"),
    // 默认用本机的 int8_convrot 权重；NVFP4 已装在 .tela/models，但实测不快（见 .tela/bench-results.md）
    // 2026-12-18 换成 FL2VA int8：同卡实测同一条 73 帧片子 95 s（ref2va+pika 时代）→ 84 s，
    // 且 FL2VA 吃 ref（参考图当首帧用）与 last_frame，一条权重同时管「参考驱动」和「首尾帧」。
    checkpoint: process.env.TELA_CHECKPOINT || saved.checkpoint || "minimax_h3_fl2va_pruned_int8_convrot.safetensors",
    /**
     * 出图专用权重：image-int4（10.98 GB）。tela 会在同一个 daemon 里按请求的 model 换权重，
     * 所以不需要第二个端口——实测同 daemon 1024² 出图 13 s，而为它多开一个 daemon 反而因宿主内存
     * 被挤到 disk tier、慢到 49 s。
     */
    imageCheckpoint: process.env.TELA_IMAGE_CHECKPOINT || saved.imageCheckpoint || "minimax-h3-image-int4.safetensors",
    /**
     * tela 的 LoRA 写法：file[:strength[:fold|branch|ref]]。
     * fold 比 branch 快约 12%（branch 会关掉 quant_norm / swiglu_quant 两条快路径，实测 5.2 s 片 177 s vs 193 s）；
     * 但预量化 checkpoint（NVFP4/INT4）只接受 branch，换成那几个权重时要用 TELA_LORA 覆盖成 :1.0:branch。
     */
    lora: process.env.TELA_LORA || saved.lora || "none",
    // 0.5.19 的 auto 预算在这张 16 GB 卡上只算到 14119 MiB，少驻留 4 块、DiT 从 184 s 涨到 407 s；
    // 14gb 是实测甜点：73 帧 1312×736 出片 84 s（10gb 95 s，15/16gb 无增益、peak 已 13.8 GB）。
    vramBudget: process.env.TELA_VRAM_BUDGET || saved.vramBudget || "14gb",
    /**
     * 0.5.24 起的三条加速开关，都挂在 serve 上（见 tela --help）：
     * - stepCache=liteca：拿低秩 AdaLN 预测下一步，只在「≥10 步 + 确定性采样器（euler / dpmpp_2m /
     *   res_multistep / piflow）」生效；6 步蒸镏 Pika、lcm / *_sde、多段 res_2s、--spectral、--slg
     *   这些 tela 会自己跳过，所以快档默认开着也不会变慢，25 步 Base H3 才吃到 1.7–1.9 倍。
     * - spectral：on 是粗到细 DCT（偏 T2V）；speed 额外把参照图 / 参照视频的密集潜变量也缩，
     *   只有 Ref2VA / Remake 这类带参照的用法才用得上。Spark 同开时的音轨杂音由 0.5.25 修掉。
     * - videoCodec：auto 走 libx264；nvenc 时配合 video-preset（p4 是 47.23dB 那档）。
     */
    stepCache: process.env.TELA_STEP_CACHE || saved.stepCache || "liteca",
    spectral: process.env.TELA_SPECTRAL || saved.spectral || "off",
    videoCodec: process.env.TELA_VIDEO_CODEC || saved.videoCodec || "auto",
    videoPreset: process.env.TELA_VIDEO_PRESET || saved.videoPreset || "p4",
    /**
     * 0.5.26 的 --idle-unload-seconds：daemon 空闲这么久就把权重卸掉还显存。
     * 0 = 不卸（老行为）。16 GB 卡上设 180~300 s 最舒服：出一批片之间不互相抢显存，
     * 又不用每次手动掐 daemon。老引擎没有这个参数，ensureServe 里按版本闸住。
     */
    idleUnloadSec: process.env.TELA_IDLE_UNLOAD_SEC || saved.idleUnloadSec || "0"
  };
}

/** 可改的运行配置项（写回 .tela/config.json，下次起 daemon 生效） */
const RUNTIME_FIELDS = {
  checkpoint: (v) => String(v || "").trim(),
  lora: (v) => String(v || "none").trim(),
  vramBudget: (v) => String(v || "auto").trim(),
  stepCache: (v) => (/^(off|reuse|tea|taylor|reuse\+tea|reuse\+taylor|liteca)$/.test(String(v)) ? String(v) : null),
  spectral: (v) => (/^(off|on|speed)(:[^:]*)*$/.test(String(v)) ? String(v) : null),
  videoCodec: (v) => (/^(auto|libx264|h264_nvenc)$/.test(String(v)) ? String(v) : null),
  videoPreset: (v) => String(v || "").trim() || null,
  idleUnloadSec: (v) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > 3600) return null;
    return String(Math.round(n));
  }
};

/** 读出给前端用的运行配置（含默认值，方便下拉直接显示） */
export function runtimeConfig() {
  const cfg = resolveConfig();
  return {
    checkpoint: cfg.checkpoint,
    lora: cfg.lora,
    vramBudget: cfg.vramBudget,
    stepCache: cfg.stepCache,
    spectral: cfg.spectral,
    videoCodec: cfg.videoCodec,
    videoPreset: cfg.videoPreset,
    idleUnloadSec: cfg.idleUnloadSec,
    version: exeVersion()
  };
}

/**
 * 改运行配置：只认白名单字段，写回 .tela/config.json，再把 daemon 停掉。
 * 下次出片 ensureServe 会按新参数重起（84 s 那条是热起的基线，冷启约 20 s 权重读取）。
 */
export async function saveRuntimeConfig(patch) {
  const file = configFile();
  let prev = {};
  try {
    prev = JSON.parse(fs.readFileSync(file, "utf8")) || {};
  } catch {
    prev = {};
  }
  const next = { ...prev };
  const applied = [];
  for (const [key, cast] of Object.entries(RUNTIME_FIELDS)) {
    if (!(key in (patch || {}))) continue;
    const value = cast(patch[key]);
    if (value === null) throw new Error(`配置项 ${key} 的值不合法：${patch[key]}`);
    next[key] = value;
    applied.push(key);
  }
  if (!applied.length) throw new Error("没有可写的配置项");
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, JSON.stringify(next, null, 2));
  // 停掉旧 daemon：serve 的开关是启动参数，不换进程就不生效
  await killDaemon().catch(() => {});
  return { applied, config: runtimeConfig() };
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
 * 出片画布档位。UI 上只给这三个，名字就是它的真实像素量，不再拿 360P/480P/720P 骗人。
 * auto = 一直以来的默认（0.97 MP，16:9 落 1312×736，720p 级）；
 * high / 2k 才会真的把渲染画布撑大，显存吃紧时出片时间按面积线性上涨。
 */
export const RES_PRESETS = {
  draft: { mp: 0.46, label: "草稿 0.46 MP（480p 级）" },
  auto: { mp: 0.97, label: "自动（0.97 MP · 720p 级）" },
  high: { mp: 1.5, label: "高 1.5 MP" },
  "2k": { mp: 2.07, label: "2K 2.07 MP" }
};

/** 档位名 → 兆像素。老项目里的 360P…1080P 从来就是名义档位（一直按 0.97 MP 出），照旧映射到 auto，尺寸不跳变。 */
export function mpFor(resolution) {
  const key = String(resolution || "").trim().toLowerCase();
  return RES_PRESETS[key]?.mp || RES_PRESETS.auto.mp;
}

/**
 * 按项目的画幅（"16:9"）算出一对 32 的倍数的宽高，面积贴近 mp 兆像素。
 * 不能用 size:"0.92mp" —— 那是「跟随第一张参考图的比例」，角色卡是方图时出片就成正方形（3-2 就是这么翻的）。
 * 竖画幅先按横的比例算再交换宽高，否则长边会被 1408 的上限卡住（9:16 撑不到 2 MP）。
 */
export function sizeFor(aspect, mp = 0.97) {
  const m = /^(\d+(?:\.\d+)?)\s*[:x/]\s*(\d+(?:\.\d+)?)$/.exec(String(aspect || "16:9"));
  const ratio = m ? Number(m[1]) / Number(m[2]) : 16 / 9;
  const portrait = ratio < 1;
  const r = portrait ? 1 / ratio : ratio;
  const target = mp * 1e6;
  let best = null;
  for (let h = 512; h <= 1408; h += 32) {
    const w = Math.max(32, Math.round((h * r) / 32) * 32);
    if (w > 2048) continue;
    const areaErr = Math.abs(w * h - target) / target;
    const ratioErr = Math.abs(w / h - r) / r;
    const score = areaErr + ratioErr * 4;
    if (!best || score < best.score) best = { score, width: w, height: h };
  }
  return portrait ? { width: best.height, height: best.width } : { width: best.width, height: best.height };
}

/**
 * 端口上是不是已经有人在监听（哪怕还没 ready）。
 * 用来避免「两个 server 进程同时冷启各起一个 daemon」——后起的那个 bind 失败，
 * 却照样把 18 GB 权重读进内存白吃一半宿主内存。
 */
function portInUse(baseUrl) {
  return new Promise((resolve) => {
    let target;
    try {
      target = new URL(baseUrl);
    } catch {
      return resolve(false);
    }
    const sock = net.connect({ host: target.hostname, port: Number(target.port) || 80 });
    const done = (value) => {
      try {
        sock.destroy();
      } catch {
        /* 已经断了 */
      }
      resolve(value);
    };
    sock.setTimeout(1500, () => done(false));
    sock.once("connect", () => done(true));
    sock.once("error", () => done(false));
  });
}

/** 机器上是否已有 tela.exe 进程（加载早期端口还没 listen，光看端口会漏） */
function telaProcesses() {
  try {
    const out = execFileSync("tasklist", ["/FI", "IMAGENAME eq tela.exe", "/FO", "CSV", "/NH"], {
      windowsHide: true,
      encoding: "utf8"
    });
    return (String(out).match(/tela\.exe/gi) || []).length;
  } catch {
    return 0;
  }
}

/**
 * 一次短 JSON 往返。必须走 node:http 而不是 fetch/undici：
 * undici 默认的 keep-alive 连接池会在 tela 重启后留着死 socket，之后所有请求直接
 * ECONNREFUSED（本机实测：引擎明明 ready，工作台却一直报 fetch failed → 反复重启引擎）。
 * 这里禁用连接复用，每次新建 TCP，状态判断才不会被脏池骗过去。
 */
async function shortJson(url, timeoutMs, options = {}) {
  const method = String(options.method || "GET").toUpperCase();
  const payload = options.body != null ? Buffer.from(String(options.body), "utf8") : null;
  const target = new URL(url);
  return await new Promise((resolve, reject) => {
    const headers = { ...(options.headers || {}) };
    if (payload) {
      headers["Content-Type"] = headers["Content-Type"] || "application/json";
      headers["Content-Length"] = payload.length;
    }
    headers.Connection = "close";
    const req = http.request(
      {
        hostname: target.hostname,
        port: target.port || 80,
        path: target.pathname + target.search,
        method,
        headers,
        agent: false // 不复用连接：tela 被杀/重启后不会复用死 socket
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let data = null;
          try {
            data = text ? JSON.parse(text) : null;
          } catch {
            data = { raw: text };
          }
          if (!res.statusCode || res.statusCode >= 400) {
            reject(new Error(`tela ${res.statusCode}：${data?.error || data?.raw || "请求失败"}`));
            return;
          }
          resolve(data);
        });
      }
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`tela ${method} ${target.pathname} 超时`)));
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

export async function status() {
  const cfg = resolveConfig();
  try {
    // 出图/出片进行中时 /health 会变慢（几秒才回），超时太短会被误判成「引擎没起」→ 又去 spawn 第二个
    const health = await shortJson(`${cfg.base}/health`, 8000);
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
      checkpoint: cfg.checkpoint,
      stepCache: cfg.stepCache,
      spectral: cfg.spectral,
      videoCodec: cfg.videoCodec,
      videoPreset: cfg.videoPreset,
      idleUnloadSec: cfg.idleUnloadSec,
      version: exeVersion()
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
    serveLock = ensureServeWithRetry({ timeoutMs }).finally(() => {
      serveLock = null;
    });
  }
  return serveLock;
}

let serveLock = null;
/**
 * CLI 独占显存标记：超分 / 换脸这类本地 CLI 任务跑的时候，daemon 那条预热链不能再动。
 * 它的降档重试里有 `killDaemon()`（taskkill /IM tela.exe /F），会把正在跑的 CLI 一起杀掉，
 * 表现就是「任务跑到一半退出码 1、日志里只有加载信息」。
 */
let cliExclusive = false;

export function setExclusive(value) {
  cliExclusive = Boolean(value);
}

const OOM_RE = /out of memory/i;

/**
 * 起 daemon 时按显存预算逐级降档：桌面/微信/浏览器多占一点，16 GB 卡的 14gb 档就会 preflight OOM，
 * 然后卡在 mmap 流式里不 ready（等满 180 s 报「起不来」）。先按配置档试，OOM 就杀掉重来，
 * 依次降到 12gb / 10gb——宁可少驻留慢一点，也别让生图直接失败。
 */
async function ensureServeWithRetry({ timeoutMs }) {
  const cfg = resolveConfig();
  const ladder = [...new Set([cfg.vramBudget, "12gb", "10gb"].filter((b) => b && b !== "auto"))];
  let lastError = null;
  for (let i = 0; i < ladder.length; i += 1) {
    if (cliExclusive) throw new Error("本地 CLI 任务正独占显存，本次不起 daemon");
    try {
      return await ensureServeOnce({ timeoutMs, budget: ladder[i] });
    } catch (error) {
      lastError = error;
      if (!OOM_RE.test(String(error?.message || ""))) throw error;
      if (i === ladder.length - 1) break;
      // 降档重试要杀 daemon：CLI 正在跑就到此为止，别把人家杀了
      if (cliExclusive) throw new Error("本地 CLI 任务正独占显存，停止 daemon 预热重试");
      console.log(`  [tela] 按 ${ladder[i]} 起不来（显存不够），降一档重试`);
      await killDaemon().catch(() => {});
      await sleep(8000); // 等驱动把被杀进程的显存还回来
    }
  }
  throw lastError;
}

async function ensureServeOnce({ timeoutMs, budget: budgetOverride }) {
  const cfg = resolveConfig();
  aborted = false;
  const alive = await status();
  if (alive.ok && alive.ready) {
    // 权重/LoRA 是 serve 的启动参数，改配置不会热加载。daemon 里跑的还是旧权重时直接换进程，
    // 否则「配置改了但出片还是老样子」（欠去噪、糊、抖）会一直查不出原因。
    const want = String(cfg.checkpoint || "");
    const got = String(alive.checkpoint || "");
    if (!want || !got || got === want) return alive;
    await killDaemon().catch(() => {});
    await sleep(1500);
  }
  // 端口已被占（通常是另一个 server 进程正在冷启，或上一轮僵尸进程）：先等它 ready，
  // 别再起第二个 daemon——两个一起读 18 GB 权重，宿主内存和显存都会被吃穿，最后一个都不 ready。
  // 注意要连「进程在但端口还没 listen」（冷启前 20 s）也算：只看端口会漏掉这一段。
  if ((await portInUse(cfg.base)) || telaProcesses() > 0) {
    // 最长等 3 分钟：首次出图要把 image 权重读进显存，期间 /health 可能一直不 ready
    for (let i = 0; i < 36; i += 1) {
      await sleep(5000);
      const again = await status();
      if (again.ok && again.ready) return again;
    }
    await killDaemon().catch(() => {});
    await sleep(2500);
  }
  if (!fs.existsSync(cfg.exe)) throw new Error(`找不到 tela 可执行文件：${cfg.exe}（先跑一次 .tela 里的下载脚本）`);  if (!fs.existsSync(cfg.modelsDir)) throw new Error(`找不到权重目录：${cfg.modelsDir}`);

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
  const budget = String(budgetOverride || cfg.vramBudget || "");
  if (budget && budget !== "auto") args.push("--vram-budget", budget);
  // 0.5.24+ 的加速开关：默认值不传参数就等价于 tela 自己的默认，只有显式开了才进命令行
  if (cfg.stepCache && cfg.stepCache !== "off") args.push("--step-cache", cfg.stepCache);
  if (cfg.spectral && cfg.spectral !== "off") args.push("--spectral", cfg.spectral);
  if (cfg.videoCodec && cfg.videoCodec !== "auto") args.push("--video-codec", cfg.videoCodec);
  // NVENC 的 preset（p1..p7）对 libx264 无效，别混着传
  if (cfg.videoCodec === "h264_nvenc" && cfg.videoPreset) args.push("--video-preset", cfg.videoPreset);
  // 0.5.26 才有的空闲卸载：老引擎不认这个参数会直接起不来，所以先对版本
  const idle = Number(cfg.idleUnloadSec) || 0;
  if (idle > 0 && atLeast("0.5.26")) args.push("--idle-unload-seconds", String(idle));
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
    const fatal = fresh.split(/\r?\n/).filter(Boolean).reverse().find((line) => /(cannot open|no such file|invalid|panic|out of memory)/i.test(line)) || "";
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
  // 出片也走同一道兜底：任务队列会在提交前 ensure，但图生视频这类直调入口没有，别让它吃到连接被拒
  await ensureServe({ timeoutMs: 300000 });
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
      // genSec：daemon 自己记的这段任务耗时（created_at→completed_at），不含我们这边的参考图编码与下载
      const genSec = Number(job.elapsed_s) > 0 ? Number(job.elapsed_s) : wallSec;
      return {
        ok: true,
        jobId,
        frames,
        bytes: body2.length,
        wallSec,
        wall_ms: Math.round(wallSec * 1000),
        genSec: +genSec.toFixed(1),
        gen_ms: Math.round(genSec * 1000)
      };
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
  // 出图和出片共用同一个 daemon：没跑时先拉起来（冷启约 20 s），别让前端直接吃到 connect ECONNREFUSED
  // 这台机 16 GB 卡 + 桌面常占 1.5 GB 时，冷启要到 12gb/10gb 档并反复重试，实测 20–100 s，
  // 所以这里给足 300 s：宁可多等，也别在加载到一半时被判「起不来」白等 180 s 再失败一次。
  const bootStarted = Date.now();
  await ensureServe({ timeoutMs: 300000 });
  const bootSec = +((Date.now() - bootStarted) / 1000).toFixed(1);
  const started = Date.now();

  const payload = {
    prompt: String(body.prompt || ""),
    // 出图走专用的 image-int4 权重，不再借视频 checkpoint 顺带出图
    model: body.model || cfg.imageCheckpoint,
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

  let res;
  try {
    res = await requestJson("POST", "/v1/images/generations", payload, timeoutMs);
  } catch (error) {
    // 中途 daemon 被掐（切配置 / 手动掐进程）时再拉起一次，别把连接被拒原样丢给界面
    if (!/ECONNREFUSED|ECONNRESET|socket hang up/i.test(String(error?.message || error))) throw error;
    await ensureServe({ timeoutMs: 300000 });
    res = await requestJson("POST", "/v1/images/generations", payload, timeoutMs);
  }
  const item = Array.isArray(res?.data) ? res.data[0] : null;
  const b64 = item?.b64_json || item?.b64 || "";
  if (!b64) throw new Error(`tela 没回图片数据：${JSON.stringify(res).slice(0, 200)}`);
  const bytes = Buffer.from(b64, "base64");
  await fsp.mkdir(path.dirname(body.out), { recursive: true });
  await fsp.writeFile(body.out, bytes);
  const wallSec = +((Date.now() - started) / 1000).toFixed(1);
  return { ok: true, bytes: bytes.length, wallSec, wall_ms: Math.round(wallSec * 1000), bootSec };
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
 * 超分（RelayVSR / SeedVR2 / RefVSR）：serve 的 /v1 接口没有 upscaler，只能走本地 CLI。
 * 一张卡同时只能跑一个引擎，调用前先把 daemon 停掉让出显存。
 * upscaler 传 refvsr / refvsr2k 时走 TaoMate-RefVSR 那条通路（见 refvsrUpscale）。
 */
export async function upscale(srcAbs, outAbs, opts = {}) {
  const { scale = 2, detail, upscaler = "relayvsr", onProgress } = opts;
  if (/^refvsr/i.test(String(upscaler))) return refvsrUpscale(srcAbs, outAbs, { ...opts, scale });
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
  return runCli(args, outAbs, onProgress, "超分");
}

/** RefVSR 的基座：参考驱动的 2 步潜变量超分，只挂 Ref2VA（FL2VA 没这套 LoRA） */
function refvsrCheckpoint() {
  return (
    process.env.TELA_REFVSR_CHECKPOINT ||
    savedConfig().refvsrCheckpoint ||
    "minimax_h3_ref2va_pruned_int8_convrot.safetensors"
  );
}

/**
 * TaoMate-RefVSR 2K（0.5.24 起 tela 原生）：把已有片子丢给 --canvas，靠 --latent-upscaler 学出来的
 * 3D 潜变量放大器抬分辨率，再用配套 rank128 适配器 LoRA 补细节。两个权重必须成对使用。
 * 参照图可选：给了就走「参考引导」，不给就纯放大（细节不像参考图那样被纠正）。
 *
 * LoRA 必须挂 :branch —— 本机基座是 int8_convrot 预量化，`:ref` 模式在这套权重上 416 个张量
 * 一个都匹配不上（实测直接报 "0 adapter tensors matched"），`:branch` 能挂 208 组因子对。
 */
export async function refvsrUpscale(srcAbs, outAbs, { scale = 2, denoise, steps, prompt, refs, onProgress } = {}) {
  const cfg = resolveConfig();
  const upsampler = process.env.TELA_REFVSR_UPSAMPLER || savedConfig().refvsrUpsampler || "upsampler.safetensors";
  const adapter = process.env.TELA_REFVSR_ADAPTER || savedConfig().refvsrAdapter || "adapter.safetensors";
  const spec = [
    `${upsampler}:x${Number(scale) || 2}`,
    Number.isFinite(Number(steps)) && Number(steps) > 0 ? `:steps=${Math.min(2, Number(steps))}` : "",
    denoise === undefined || denoise === null || denoise === "" ? "" : `:denoise=${Number(denoise)}`
  ].join("");
  const args = [
    "render",
    "--models", cfg.modelsDir,
    "--checkpoint", refvsrCheckpoint(),
    "--lora", `${adapter}:1.0:branch`,
    "--canvas", srcAbs,
    "--latent-upscaler", spec,
    // 原片音轨照搬，别让 H3 重新生成一遍
    "--audio", srcAbs,
    "--prompt", String(prompt || "保持原片的内容、构图与运镜，按参考补齐细节"),
    "--vram-budget", cfg.vramBudget,
    "--spill-dir", path.join(TMP_DIR, "spill"),
    "-o", outAbs
  ];
  for (const ref of Array.isArray(refs) ? refs : []) {
    if (ref && fs.existsSync(ref)) args.splice(args.indexOf("--prompt"), 0, "--ref", ref);
  }
  return runCli(args, outAbs, onProgress, "RefVSR 超分");
}

/* ---------------- 换脸（FaceFix） ----------------
 * tela 的原生换脸不是逐帧贴图，而是：用一张黑白遮罩圈出要换的脸 → 整段按 --canvas 锁住遮罩外像素 →
 * --facefix 把所有帧遮罩的并集包围盒裁出来、超高分辨率重绘、羽化贴回 → 重绘区由 --ref 那张脸决定长相。
 * 遮罩我们本地算：YuNet 逐帧检测最大脸 → 椭圆覆盖 → 检不到就沿用上一帧（防抖），2× 放大补检小脸。
 * 实测口径：60 帧 896×512 · denoise 0.95 · 原生脸 240×320 级，约 75–80s 出片，峰值显存 14.4GiB。
 */
const FACESWAP_MODEL = path.join(ROOT, ".tela", "tools", "yunet.onnx");
const FACESWAP_SCRIPT = path.join(ROOT, "tools", "faceswap", "face_mask.py");

/** 遮罩脚本与 YuNet 模型按「models 目录的兄弟 tools 目录」找：安装版的 ROOT 不是工作区，只能靠 TELA_MODELS 反推 */
function faceswapToolsDir() {
  return path.dirname(resolveConfig().modelsDir);
}

function faceswapScriptPath() {
  const candidates = [
    process.env.TELA_FACEMASK_SCRIPT,
    path.join(faceswapToolsDir(), "tools", "face_mask.py"),
    FACESWAP_SCRIPT
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || FACESWAP_SCRIPT;
}

function faceswapModelPath() {
  const candidates = [
    process.env.TELA_FACEMASK_MODEL,
    path.join(faceswapToolsDir(), "tools", "yunet.onnx"),
    FACESWAP_MODEL
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || FACESWAP_MODEL;
}

function faceswapCheckpoint() {
  return (
    process.env.TELA_FACESWAP_CHECKPOINT ||
    savedConfig().faceswapCheckpoint ||
    "minimax_h3_ref2va_pruned_int8_convrot.safetensors"
  );
}

function faceswapLora() {
  return process.env.TELA_FACESWAP_LORA || savedConfig().faceswapLora || "pika_h3_flex_ref2va_v1_bf16.safetensors:1.0:branch";
}

/** 换脸是 CLI 独占显存（daemon 已被 killDaemon 让出去），预算按 14gb 给；桌面占 3GB 时 10gb 档会在加载中途静默退出 */
function faceswapVram() {
  return process.env.TELA_FACESWAP_VRAM || savedConfig().faceswapVram || "14gb";
}

/** 解释器挑能 import cv2 的那个并缓存：Electron / 计划任务 / 终端里的 PATH 各不相同，裸 "python" 会撞到没装 opencv 的版本 */
let faceMaskPyCache = "";
function faceswapPython() {
  if (faceMaskPyCache) return faceMaskPyCache;
  const candidates = [
    process.env.TELA_FACEMASK_PY,
    process.env.TELA_PYTHON,
    "python",
    "py",
    "C:\\Program Files\\Python310\\python.exe",
    "C:\\Program Files\\Python313\\python.exe",
    "C:\\Program Files\\Python312\\python.exe",
    "C:\\Program Files\\Python311\\python.exe",
    path.join(process.env.LOCALAPPDATA || "", "Programs", "Python", "Python313", "python.exe"),
    path.join(process.env.LOCALAPPDATA || "", "Programs", "Python", "Python312", "python.exe")
  ].filter(Boolean);
  for (const cand of candidates) {
    try {
      const out = execFileSync(cand, ["-c", "import cv2,sys;sys.stdout.write(cv2.__version__)"], {
        encoding: "utf8",
        timeout: 20000,
        windowsHide: true
      });
      if (String(out).trim()) {
        faceMaskPyCache = cand;
        console.log(`[换脸] 人脸遮罩用解释器：${cand}（cv2 ${String(out).trim()}）`);
        return cand;
      }
    } catch {
      /* 换下一个候选 */
    }
  }
  throw new Error("找不到装了 opencv 的 python（pip install opencv-python-headless），可用环境变量 TELA_FACEMASK_PY 指定解释器路径");
}

/** 逐帧人脸遮罩：spawn python 跑 tools/faceswap/face_mask.py，失败时把 stderr 尾巴带出去 */
function buildFaceMask(srcAbs, maskAbs, { grow = 6, pick = "largest", minScore = 0.5, onProgress } = {}) {
  const py = faceswapPython();
  const script = faceswapScriptPath();
  const model = faceswapModelPath();
  const args = [
    srcAbs,
    maskAbs,
    "--model", model,
    "--grow", String(Math.max(0, Math.round(Number(grow) || 0))),
    "--pick", String(pick || "largest"),
    "--min-score", String(Number(minScore) || 0.5)
  ];
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(script)) return reject(new Error("缺换脸遮罩脚本 face_mask.py（tools/faceswap 里）"));
    if (!fs.existsSync(model)) return reject(new Error("缺人脸检测模型 yunet.onnx（.tela/tools 里）"));
    const logAbs = path.join(LOG_DIR, `facemask-${Date.now().toString(36)}.log`);
    const sink = fs.createWriteStream(logAbs, { flags: "a" });
    sink.write(`script=${script}\nmodel=${model}\nargs=${args.join(" ")}\n`);
    const child = spawn(py, [script, ...args], { cwd: ROOT, windowsHide: true, env: { ...process.env } });
    let tail = "";
    const eat = (chunk) => {
      const text = String(chunk);
      sink.write(text);
      tail = (tail + text).slice(-2000);
      if (!onProgress) return;
      for (const line of text.split(/\r?\n/)) if (line.trim() && /mask 完成|%|Traceback|Error/i.test(line)) onProgress(line.trim());
    };
    child.stdout.on("data", eat);
    child.stderr.on("data", eat);
    child.on("error", (err) => {
      sink.end();
      reject(new Error(`调不起 python（${py}）：${err.message}`));
    });
    child.on("close", (code) => {
      sink.end();
      if (code !== 0) return reject(new Error(`人脸遮罩失败（退出码 ${code}，日志 ${logAbs}）：${tail.slice(-400)}`));
      const stat = fs.statSync(maskAbs, { throwIfNoEntry: false });
      if (!stat || stat.size < 1024) return reject(new Error("人脸遮罩没生成出来（片子里可能没检测到人脸）"));
      resolve({ ok: true, bytes: stat.size, log: logAbs, tail });
    });
  });
}

/**
 * 换脸主流程：遮罩 → tela CLI 重绘 → 落盘。
 *
 * 长片必须分段：FaceFix 的收益来自「把所有帧遮罩的并集裁出来只重绘那一块」，帧越多并集越大，
 * 15s/362 帧时 crop 直接等于整帧、显存规划被压到 4.5GiB，实测会静默退出（OOM）。
 * 所以按 ≤96 帧一段切开，每段单独算遮罩、单独 render（crop 才收得紧），最后拼回整片并沿用源音轨。
 *
 * @param {string} srcAbs 源片（成品/超分/预览都行）
 * @param {string} faceAbs 目标脸参考图（角色卡变体或上传的真人照）
 */
export async function faceSwap(srcAbs, faceAbs, outAbs, { denoise = 0.95, grow = 6, feather = 14, pick = "largest", prompt, onProgress } = {}) {
  const cfg = resolveConfig();
  if (!fs.existsSync(srcAbs)) throw new Error("源视频不在了");
  if (!faceAbs || !fs.existsSync(faceAbs)) throw new Error("没给换脸参考图（脸模）");

  await fsp.mkdir(path.dirname(outAbs), { recursive: true });
  await fsp.mkdir(TMP_DIR, { recursive: true });

  const dn = Math.min(1, Math.max(0.3, Number(denoise) || 0.95));
  const featherPx = Math.max(1, Math.round(Number(feather) || 14));
  const fps = Number(process.env.TELA_FACESWAP_FPS) || 24;
  const maxFrames = Math.max(24, Number(process.env.TELA_FACESWAP_CHUNK_FRAMES) || 96);
  const duration = (await probeDuration(srcAbs)) || 0;
  const totalFrames = Math.max(1, Math.round(duration * fps));
  const promptText = String(
    prompt ||
      "Replace the face with the person from <Picture 1>, preserving his exact facial features, eyebrows, eyes, nose and mouth, matching the original head pose, expression, age and lighting."
  );
  // 提示词走 @文件：直接当参数传（含空格与 <Picture 1> 尖括号）时 tela 会在加载权重前就退出
  const promptFile = path.join(TMP_DIR, `faceprompt_${Date.now().toString(36)}.txt`);
  await fsp.writeFile(promptFile, promptText, "utf8");

  const renderOne = async (canvasAbs, maskAbs, segOutAbs) => {
    // 段与段之间是连续起 CLI：上一段退出后显存要几秒才回收，不等就会 OOM 静默退出
    const idle = await waitGpuIdle(11000, 120000);
    if (!idle) await waitGpuRoom(11000, 60000);
    const args = [
      "render",
      "--models", cfg.modelsDir,
      "--checkpoint", faceswapCheckpoint(),
      "--quant", "dit=int8",
      "--quant", "text=int8",
      "--quant", "vae-video-dec=int8",
      "--lora", faceswapLora(),
      "--canvas", canvasAbs,
      "--mask", `${maskAbs}:feather=${featherPx}`,
      "--facefix",
      "--denoise", String(dn),
      "--ref", faceAbs,
      "--audio", canvasAbs,
      "--seed", "42",
      "--vram-budget", faceswapVram(),
      "--spill-dir", path.join(TMP_DIR, "spill"),
      "--prompt", `@${promptFile}`,
      "-o", segOutAbs
    ];
    return runCli(args, segOutAbs, onProgress, "换脸");
  };

  // 短片：一段跑完
  if (totalFrames <= maxFrames) {
    const maskAbs = path.join(TMP_DIR, `facemask_${Date.now().toString(36)}.mp4`);
    onProgress?.("计算逐帧人脸遮罩…");
    try {
      await buildFaceMask(srcAbs, maskAbs, { grow, pick, onProgress });
      return await renderOne(srcAbs, maskAbs, outAbs);
    } finally {
      await fsp.rm(maskAbs, { force: true }).catch(() => {});
      await fsp.rm(`${maskAbs}.raw.mp4`, { force: true }).catch(() => {});
      await fsp.rm(promptFile, { force: true }).catch(() => {});
    }
  }

  // 长片：按 ≤maxFrames 帧一段切开，逐段换脸后再拼
  const segCount = Math.max(1, Math.ceil(totalFrames / maxFrames));
  // 均分而不是「末段吃零头」：尾段只剩几帧时 tela 那边容易出空片
  const segSec = duration / segCount;
  const workDir = path.join(TMP_DIR, `faceswap_${Date.now().toString(36)}`);
  await fsp.mkdir(workDir, { recursive: true });
  const segFiles = [];
  const started = Date.now();
  try {
    for (let i = 0; i < segCount; i += 1) {
      const startSec = i * segSec;
      const thisSec = Math.min(segSec, Math.max(0.1, duration - startSec));
      const tag = `seg${String(i + 1).padStart(2, "0")}`;
      const cutAbs = path.join(workDir, `${tag}.mp4`);
      const maskAbs = path.join(workDir, `${tag}_mask.mp4`);
      const outSeg = path.join(workDir, `${tag}_swap.mp4`);
      onProgress?.(`[${i + 1}/${segCount}] 切段 ${startSec.toFixed(1)}s 起 ${thisSec.toFixed(1)}s`);
      await runFfmpeg([
        "-y", "-v", "error",
        "-ss", startSec.toFixed(3), "-t", thisSec.toFixed(3), "-i", srcAbs,
        "-c:v", "libx264", "-crf", "16", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "128k", cutAbs
      ]);
      await buildFaceMask(cutAbs, maskAbs, { grow, pick, onProgress });
      await renderOne(cutAbs, maskAbs, outSeg);
      segFiles.push(outSeg);
      await fsp.rm(cutAbs, { force: true }).catch(() => {});
      await fsp.rm(maskAbs, { force: true }).catch(() => {});
      await fsp.rm(`${maskAbs}.raw.mp4`, { force: true }).catch(() => {});
    }
    // 拼画面：用 concat 滤镜重编码（-c copy 的 demuxer 拼接会在段边界丢帧，实测 362 帧拼成 343 帧）
    const joined = path.join(workDir, "joined.mp4");
    onProgress?.("拼接各段…");
    const inputs = segFiles.flatMap((f) => ["-i", f]);
    const filter = `${segFiles.map((_, i) => `[${i}:v]`).join("")}concat=n=${segFiles.length}:v=1:a=0[v]`;
    await runFfmpeg([
      "-y", "-v", "error",
      ...inputs,
      "-filter_complex", filter,
      "-map", "[v]",
      "-r", String(fps),
      "-c:v", "libx264", "-crf", "16", "-pix_fmt", "yuv420p",
      joined
    ]);
    // 音轨沿用源片（换脸不动声音）
    const hasAudio = await probeHasAudio(srcAbs).catch(() => false);
    if (hasAudio) {
      await runFfmpeg([
        "-y", "-v", "error",
        "-i", joined, "-i", srcAbs,
        "-map", "0:v:0", "-map", "1:a:0",
        "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-shortest", outAbs
      ]);
    } else {
      await fsp.copyFile(joined, outAbs);
    }
    const stat = fs.statSync(outAbs);
    return { ok: true, bytes: stat.size, wallSec: Math.round((Date.now() - started) / 100) / 10, out: outAbs };
  } finally {
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
    await fsp.rm(promptFile, { force: true }).catch(() => {});
  }
}

/**
 * 单张图换脸：和视频同一套 FaceFix，只是遮罩是一张 png、输出是一张 png。
 * `--canvas 图 --mask mask.png:feather=N --facefix --denoise 0.95 --ref 脸图`，
 * 只重绘脸部椭圆那一块，其余像素严格锁住（眼镜、发丝、背景都不动）。
 */
export async function faceSwapImage(srcAbs, faceAbs, outAbs, { denoise = 0.95, grow = 6, feather = 14, prompt, onProgress } = {}) {
  const cfg = resolveConfig();
  if (!fs.existsSync(srcAbs)) throw new Error("源图不在了");
  if (!faceAbs || !fs.existsSync(faceAbs)) throw new Error("没给换脸参考图（脸模）");

  await fsp.mkdir(path.dirname(outAbs), { recursive: true });
  await fsp.mkdir(TMP_DIR, { recursive: true });

  const dn = Math.min(1, Math.max(0.3, Number(denoise) || 0.95));
  const featherPx = Math.max(1, Math.round(Number(feather) || 14));
  const stamp = Date.now().toString(36);
  const maskAbs = path.join(TMP_DIR, `facemask_${stamp}.png`);
  const promptFile = path.join(TMP_DIR, `faceprompt_${stamp}.txt`);
  const promptText = String(
    prompt ||
      "Replace the face with the person from <Picture 1>, preserving his exact facial features, eyebrows, eyes, nose and mouth, matching the original head pose, expression, age and lighting."
  );
  await fsp.writeFile(promptFile, promptText, "utf8");

  onProgress?.("计算人脸遮罩…");
  try {
    await buildFaceMask(srcAbs, maskAbs, { grow, pick: "largest", minScore: 0.5, onProgress });
    await waitGpuRoom(9000, 90000);
    const args = [
      "render",
      "--models", cfg.modelsDir,
      "--checkpoint", faceswapCheckpoint(),
      "--quant", "dit=int8",
      "--quant", "text=int8",
      "--quant", "vae-video-dec=int8",
      "--lora", faceswapLora(),
      "--canvas", srcAbs,
      "--mask", `${maskAbs}:feather=${featherPx}`,
      "--facefix",
      "--denoise", String(dn),
      "--ref", faceAbs,
      "--seed", "42",
      "--vram-budget", faceswapVram(),
      "--spill-dir", path.join(TMP_DIR, "spill"),
      "--prompt", `@${promptFile}`,
      "-o", outAbs
    ];
    return await runCli(args, outAbs, onProgress, "换脸-图");
  } finally {
    await fsp.rm(maskAbs, { force: true }).catch(() => {});
    await fsp.rm(promptFile, { force: true }).catch(() => {});
  }
}

/** 等显卡把显存放出来（daemon 刚被 taskkill 时驱动还没回收，立刻起 CLI 会直接 OOM 退出） */
export async function waitGpuRoom(freeNeedMiB = 11000, timeoutMs = 120000) {
  const total = 16 * 1024;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const used = await gpuUsedMiB();
    if (used === null) return; // 没 nvidia-smi 就交给 tela 自己判断
    if (total - used >= freeNeedMiB) return;
    await sleep(1500);
  }
}

/** 当前显卡已用显存（MiB）；读不到返回 null */
function gpuUsedMiB() {
  return new Promise((resolve) => {
    const child = spawn("nvidia-smi", ["--query-gpu=memory.used", "--format=csv,noheader,nounits"], { windowsHide: true });
    let out = "";
    child.stdout.on("data", (d) => (out += d.toString()));
    child.on("error", () => resolve(null));
    child.on("close", () => resolve(Number(String(out).trim().split(/\s+/)[0]) || null));
  });
}

/** 还剩几个 tela.exe 活着（自己这条 CLI 起之前查，用来确认 daemon 真退了） */
function telaProcessCount() {
  return new Promise((resolve) => {
    const child = spawn("tasklist", ["/FI", "IMAGENAME eq tela.exe", "/NH"], { windowsHide: true });
    let out = "";
    child.stdout.on("data", (d) => (out += d.toString()));
    child.on("error", () => resolve(0));
    child.on("close", () => resolve((String(out).match(/tela\.exe/gi) || []).length));
  });
}

/**
 * 等「tela 全部退出 + 显存真空出来」再起换脸 CLI。
 * 只看 free 不够：预热 daemon 正在加载权重时会先吃满 39GB 内存再占 8–10GB 显存，
 * 这期间起 CLI 会在加载到一半时静默退出（退出码 1、日志停在 audio_refs）。
 */
export async function waitGpuIdle(freeNeedMiB = 11000, timeoutMs = 180000) {
  const total = 16 * 1024;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const alive = await telaProcessCount();
    const used = await gpuUsedMiB();
    if (alive === 0 && (used === null || total - used >= freeNeedMiB)) return true;
    await sleep(2000);
  }
  return false;
}

/** 起一条 tela CLI、把输出按行回吐、跑完检查产物 */
function runCli(args, outAbs, onProgress, label = "超分") {
  const cfg = resolveConfig();
  const started = Date.now();
  // CLI 的完整输出落盘：出问题只看 500 字尾巴会漏掉真正的报错行
  const logAbs = path.join(LOG_DIR, `cli-${label}-${Date.now().toString(36)}.log`);
  return (async () => {
    await fsp.mkdir(path.dirname(outAbs), { recursive: true });
    const sink = fs.createWriteStream(logAbs, { flags: "a" });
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
        sink.write(text);
        tail = (tail + text).slice(-4000);
        if (!onProgress) return;
        for (const line of text.split(/\r?\n/)) if (line.trim()) onProgress(line.trim());
      };
      child.stdout.on("data", eat);
      child.stderr.on("data", eat);
      child.on("error", reject);
      child.on("close", (code) => {
        sink.end();
        if (code !== 0) return reject(new Error(`tela ${label}退出码 ${code}（完整日志 ${logAbs}）：${tail.slice(-500)}`));
        const stat = fs.statSync(outAbs, { throwIfNoEntry: false });
        if (!stat) return reject(new Error(`tela ${label}跑完但没生成输出文件`));
        resolve({ ok: true, bytes: stat.size, wallSec: Math.round((Date.now() - started) / 100) / 10, out: outAbs });
      });
    });
  })();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

