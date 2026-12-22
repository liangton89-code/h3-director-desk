// tela 更新与模型补齐：查 GitHub 最新 release → 按本机构建（cu134/cu128）下载替换 .tela → 按当前配置补齐缺失模型。
// 全程后台跑，前端轮询 /api/tela/update/status 看进度。
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import http from "node:http";
import https from "node:https";
import crypto from "node:crypto";
import { ROOT } from "./store.mjs";
import { killDaemon, resolveConfig } from "./tela.mjs";

const TELA_ROOT = path.join(ROOT, ".tela");
const CONFIG_FILE = path.join(TELA_ROOT, "config.json");
const DL_DIR = path.join(TELA_ROOT, "dl");
const REPO = "sfumato-ai/tela";
const HF = "https://hf-mirror.com";
// 模型源：国内镜像优先，不通再退回官方源
const HF_BASES = ["https://hf-mirror.com", "https://huggingface.co"];
// tela 发行包源：国内代理优先，不通再退回 github
const MIRRORS = [
  (tag, name) => `https://ghfast.top/https://github.com/${REPO}/releases/download/${tag}/${name}`,
  (tag, name) => `https://gh-proxy.com/https://github.com/${REPO}/releases/download/${tag}/${name}`,
  (tag, name) => `https://github.com/${REPO}/releases/download/${tag}/${name}`
];
const API_MIRRORS = [
  (p) => `https://api.github.com/repos/${REPO}/${p}`,
  (p) => `https://ghfast.top/https://api.github.com/repos/${REPO}/${p}`,
  (p) => `https://gh-proxy.com/https://api.github.com/repos/${REPO}/${p}`
];
let hfBaseCache = { at: 0, base: "" };
let assetMirrorCache = { tag: "", at: 0, list: null };

function probeMs(url, timeoutMs = 6000) {
  const t0 = Date.now();
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      resolve(ok ? Date.now() - t0 : Infinity);
    };
    httpRequest(url, { headers: { Range: "bytes=0-0" }, timeoutMs })
      .then((res) => {
        res.resume();
        finish(res.statusCode >= 200 && res.statusCode < 400);
      })
      .catch(() => finish(false));
    setTimeout(() => finish(false), timeoutMs + 500);
  });
}

/** 自动选最快的模型源（国内镜像优先） */
async function pickHfBase() {
  if (hfBaseCache.base && Date.now() - hfBaseCache.at < 10 * 60 * 1000) return hfBaseCache.base;
  const probeUrl = (base) => `${base}/Comfy-Org/MiniMax-H3/resolve/main/vae/minimax_h3_audio_vae_fp32.safetensors`;
  const results = await Promise.all(HF_BASES.map(async (base) => ({ base, ms: await probeMs(probeUrl(base)) })));
  const ok = results.filter((r) => Number.isFinite(r.ms)).sort((a, b) => a.ms - b.ms);
  const base = ok[0]?.base || HF_BASES[0];
  hfBaseCache = { at: Date.now(), base };
  return base;
}

/** 自动选最快的 tela 发行包源（测 SHA256SUMS，国内代理优先） */
async function pickAssetMirrors(tag) {
  if (assetMirrorCache.list && assetMirrorCache.tag === tag && Date.now() - assetMirrorCache.at < 10 * 60 * 1000) {
    return assetMirrorCache.list;
  }
  const results = await Promise.all(MIRRORS.map(async (m) => ({ m, ms: await probeMs(m(tag, "SHA256SUMS.txt")) })));
  const list = results
    .sort((a, b) => (Number.isFinite(a.ms) ? a.ms : 1e15) - (Number.isFinite(b.ms) ? b.ms : 1e15))
    .map((r) => r.m);
  assetMirrorCache = { tag, at: Date.now(), list };
  return list;
}

/** 按当前配置匹配的模型清单：基础栈 + 当前 checkpoint / LoRA + 出图 + 超分 */
function modelManifest() {
  const cfg = resolveConfig();
  const lora = String(cfg.lora || "").split(":")[0];
  const items = [];
  const add = (rel, repo, remote, bytes) => {
    if (items.some((x) => x.rel === rel)) return;
    items.push({ rel, repo, path: remote, bytes: bytes || 0 });
  };
  // 基础栈
  add("text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors", "Comfy-Org/MiniMax-H3", "text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors", 27141342152);
  add("vae/minimax_h3_video_vae_int8_convrot.safetensors", "Comfy-Org/MiniMax-H3", "vae/minimax_h3_video_vae_int8_convrot.safetensors", 2811065184);
  add("vae/minimax_h3_audio_vae_fp32.safetensors", "Comfy-Org/MiniMax-H3", "vae/minimax_h3_audio_vae_fp32.safetensors", 605254808);
  // 当前配置的 checkpoint
  const ck = String(cfg.checkpoint || "");
  if (ck) {
    if (/nvfp4/i.test(ck)) add(`diffusion_models/${ck}`, "sfumato-ai/MiniMax-H3-NVFP4", `dit/${ck}`, 0);
    else if (/int4/i.test(ck)) add(`diffusion_models/${ck}`, "sfumato-ai/MiniMax-H3-INT4", `dit/${ck}`, 0);
    else if (/pruned_int8_convrot/i.test(ck)) add(`diffusion_models/${ck}`, "Comfy-Org/MiniMax-H3", `diffusion_models/${ck}`, 20970379616);
    else add(`diffusion_models/${ck}`, "Comfy-Org/MiniMax-H3", `diffusion_models/${ck}`, 0);
  }
  // 当前配置的 LoRA
  if (lora && lora !== "none") {
    add(`loras/${lora}`, "Comfy-Org/MiniMax-H3", `loras/${lora}`, /pika_h3_flex/i.test(lora) ? 1956172304 : 0);
  }
  // 出图（工作台 image_generate 用）
  add("diffusion_models/minimax-h3-image-int4.safetensors", "sfumato-ai/MiniMax-H3-INT4", "dit/minimax-h3-image-int4.safetensors", 11785306586);
  add("vae/ostris_h3_image_vae_fp16.safetensors", "ostris/ostris_h3_image_vae", "ostris_h3_image_vae_fp16.safetensors", 1168505512);
  // 超分（工作台 relayvsr）
  add("upscale_models/relayvsr_x2_lightx2v_int8_convrot.safetensors", "Comfy-Org/RelayVSR", "diffusion_models/relayvsr_x2_lightx2v_int8_convrot.safetensors", 5163295248);
  add("vae/relayvsr_flash_vae_x2_fp32.safetensors", "Comfy-Org/RelayVSR", "vae/relayvsr_flash_vae_x2_fp32.safetensors", 127759464);
  // RefVSR（TaoMate-RefVSR，0.5.24 起 tela 原生支持）：潜变量放大器 + 配套 rank128 适配器，两个必须成对
  add("latent_upscale_models/upsampler.safetensors", "TaoLiveAIGC/TaoMate-RefVSR", "upsampler.safetensors", 1382224896);
  add("loras/adapter.safetensors", "TaoLiveAIGC/TaoMate-RefVSR", "adapter.safetensors", 2480974048);
  return items;
}

function localModels() {
  const cfg = resolveConfig();
  return modelManifest().map((item) => {
    const abs = path.join(cfg.modelsDir, item.rel);
    let have = 0;
    try {
      have = fs.statSync(abs).size;
    } catch {
      have = 0;
    }
    const present = have > 0 && (!item.bytes || have === item.bytes);
    const urls = HF_BASES.map((base) => `${base}/${item.repo}/resolve/main/${item.path}`);
    return { ...item, abs: undefined, url: urls[0], urls, present, have };
  });
}

let versionCache = { at: 0, info: null };
let releaseCache = { at: 0, data: null };

export function localTela() {
  const cfg = resolveConfig();
  const exists = fs.existsSync(cfg.exe);
  if (!exists) return { exists: false, version: "", abi: 0, cuda: "", gpu: "", vramGb: 0 };
  const now = Date.now();
  if (versionCache.info && now - versionCache.at < 30000) return versionCache.info;
  const ver = spawnSync(cfg.exe, ["--version"], { encoding: "utf8", timeout: 10000, windowsHide: true });
  const text = `${ver.stdout || ""}${ver.stderr || ""}`;
  const m = /tela\s+([\d.]+)\s+\(abi\s+v(\d+)\)/i.exec(text);
  let doctor = null;
  try {
    const doc = spawnSync(cfg.exe, ["doctor", "--json", "--models", cfg.modelsDir], { encoding: "utf8", timeout: 60000, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
    doctor = JSON.parse(doc.stdout || "");
  } catch {
    doctor = null;
  }
  const info = {
    exists: true,
    version: m ? m[1] : "",
    abi: m ? Number(m[2]) : 0,
    cuda: doctor?.build?.cuda_toolkit || "",
    gpu: doctor?.gpu?.name || "",
    cc: doctor?.gpu?.cc || 0,
    vramGb: doctor?.gpu?.vram_total_mb ? +(doctor.gpu.vram_total_mb / 1024).toFixed(1) : 0,
    exe: cfg.exe
  };
  versionCache = { at: now, info };
  return info;
}

let smiCache = { at: 0, data: null };
function nvidiaSmi() {
  if (smiCache.at && Date.now() - smiCache.at < 5 * 60 * 1000) return smiCache.data;
  const r = spawnSync("nvidia-smi", ["--query-gpu=name,memory.total,driver_version", "--format=csv,noheader,nounits"], {
    encoding: "utf8",
    timeout: 8000,
    windowsHide: true
  });
  const line = String(r.stdout || "")
    .split(/\r?\n/)
    .find((x) => x.trim());
  let data = null;
  if (line) {
    const parts = line.split(",").map((s) => s.trim());
    data = { name: parts[0] || "", vramGb: parts[1] ? +(Number(parts[1]) / 1024).toFixed(1) : 0, driver: parts[2] || "" };
  }
  smiCache = { at: Date.now(), data };
  return data;
}

/** 没装 tela 时靠 GPU 型号推断该下哪个 CUDA 构建 */
function buildAssetName(local) {
  const cuda = String(local.cuda || "");
  const n = Number(cuda.split(".")[0] || 0);
  const minor = Number(cuda.split(".")[1] || 0);
  if (n === 13 && minor >= 4) return "tela-windows-x86_64-cu134.zip";
  if (n === 12 && minor >= 8) return "tela-windows-x86_64-cu128.zip";
  if (n === 13) return "tela-windows-x86_64-cu128.zip";
  const gpu = String(local.gpu || nvidiaSmi()?.name || "");
  if (/RTX\s*50\d{2}|B[12]00|GB\d{3}/i.test(gpu)) return "tela-windows-x86_64-cu134.zip";
  if (/RTX|GTX|Quadro|Tesla|A\d{4}|L\d{2}/i.test(gpu)) return "tela-windows-x86_64-cu128.zip";
  return "tela-windows-x86_64.zip";
}

function listSafetensors(dir) {
  try {
    return fs.readdirSync(dir).filter((n) => n.toLowerCase().endsWith(".safetensors"));
  } catch {
    return [];
  }
}

/**
 * 扫描本机：硬件 → tela 构建 → 模型权重，自动挑出最合适的一套并落盘到 .tela/config.json。
 * 已有权重优先用已有的；都没有时按显存选档（>=16GB 用 int8，否则用 int4）。
 */
export async function scanLocal() {
  const before = resolveConfig();
  const local = localTela();
  const smi = nvidiaSmi();
  const gpu = local.gpu || smi?.name || "";
  const vramGb = local.vramGb || smi?.vramGb || 0;
  const vramNum = Math.round(Number(vramGb) || 0);
  const cuda = local.cuda || "";
  const notes = [];
  if (gpu) notes.push(`识别到显卡：${gpu}${vramGb ? `（${vramGb} GB）` : ""}` + (cuda ? `，CUDA ${cuda}` : ""));
  else notes.push("没识别到 NVIDIA 显卡（nvidia-smi 不可用）");

  const diffusion = listSafetensors(path.join(before.modelsDir, "diffusion_models"));
  const loras = listSafetensors(path.join(before.modelsDir, "loras"));
  const ckCandidates = [
    { file: "minimax_h3_fl2va_pruned_int8_convrot.safetensors", minVram: 16, label: "FL2VA INT8（首尾帧 + 参考图，16GB 卡实测 73 帧 84 s）" },
    { file: "minimax_h3_ref2va_pruned_int8_convrot.safetensors", minVram: 16, label: "INT8（画质最好，需 16GB 显存）" },
    { file: "minimax-h3-ref2va-int4.safetensors", minVram: 0, label: "INT4（省显存）" },
    { file: "minimax-h3-ref2va-nvfp4.safetensors", minVram: 0, label: "NVFP4" }
  ];
  const fits = ckCandidates.filter((c) => !vramNum || vramNum >= c.minVram);
  const presentFits = fits.filter((c) => diffusion.includes(c.file));
  const chosen = presentFits[0] || fits[0] || ckCandidates[2];
  if (diffusion.includes(chosen.file)) notes.push(`采用本机已有权重：${chosen.file}（${chosen.label}）`);
  else notes.push(`本机缺视频主模型，按显存推荐下载：${chosen.file}（${chosen.label}）`);

  // FL2VA 没有配套 LoRA，pika 只按 ref2va 训练；套到 FL2VA 上只会掉画质，所以整档关掉
  const isFl2va = /fl2va/i.test(chosen.file);
  let loraFile = "pika_h3_flex_ref2va_v1_bf16.safetensors";
  if (!isFl2va) {
    if (!loras.includes(loraFile)) {
      const alt = loras.find((n) => /flex/i.test(n)) || loras[0] || loraFile;
      loraFile = alt;
    }
  }
  const quantized = /int4|nvfp4/i.test(chosen.file);
  const lora = isFl2va ? "none" : `${loraFile}:1.0${quantized ? ":branch" : ""}`;
  notes.push(isFl2va ? "LoRA：关（FL2VA 无配套 LoRA）" : `LoRA 采用：${lora}${loras.includes(loraFile) ? "" : "（本机缺失，需下载）"}`);

  // 16GB 卡 14gb 是实测甜点（10gb 慢 11%，15/16gb 无增益且 peak 已 13.8 GB）
  const vramBudget = vramNum >= 24 ? "24gb" : vramNum >= 16 ? "14gb" : vramNum > 0 ? `${Math.max(8, vramNum - 2)}gb` : before.vramBudget;
  const next = { checkpoint: chosen.file, lora, vramBudget, imageCheckpoint: "minimax-h3-image-int4.safetensors" };
  const changed =
    next.checkpoint !== before.checkpoint || next.lora !== before.lora || next.vramBudget !== before.vramBudget;
  if (changed) {
    let prev = {};
    try {
      prev = JSON.parse(await fsp.readFile(CONFIG_FILE, "utf8")) || {};
    } catch {
      prev = {};
    }
    await fsp.mkdir(TELA_ROOT, { recursive: true });
    await fsp.writeFile(CONFIG_FILE, JSON.stringify({ ...prev, ...next }, null, 2));
    versionCache = { at: 0, info: null };
    try {
      await killDaemon();
    } catch {
      /* daemon 没起就不用管 */
    }
    notes.push("已写入 .tela/config.json，下次渲染生效（旧 daemon 已停）");
  } else {
    notes.push("本机配置已是最优，无需修改");
  }

  const models = localModels();
  const missingModels = models.filter((m) => !m.present || (m.bytes && m.have !== m.bytes)).length;
  const modelBase = await pickHfBase();
  notes.push(`下载源自动匹配：模型 ${modelBase.replace(/^https?:\/\//, "")}（tela 发行包自动测速选国内代理）`);
  return {
    hardware: { gpu, vramGb, cuda, driver: smi?.driver || "", source: local.exists ? "tela doctor" : smi ? "nvidia-smi" : "none" },
    before: { checkpoint: before.checkpoint, lora: before.lora, vramBudget: before.vramBudget },
    after: next,
    changed,
    tela: { exists: local.exists, version: local.version, asset: buildAssetName(local) },
    models,
    missingModels,
    notes
  };
}

async function latestRelease() {
  if (releaseCache.data && Date.now() - releaseCache.at < 10 * 60 * 1000) return releaseCache.data;
  let data = null;
  let lastError = null;
  for (const mirror of API_MIRRORS) {
    try {
      data = await getJson(mirror("releases/latest"), 20000);
      break;
    } catch (error) {
      lastError = error;
    }
  }
  if (!data) throw lastError || new Error("读取最新发布失败");
  const tag = String(data.tag_name || "");
  if (!tag) throw new Error("没拿到最新版本号");
  const assets = (data.assets || []).map((a) => ({ name: a.name, size: a.size, url: a.browser_download_url }));
  releaseCache = { at: Date.now(), data: { tag, version: tag.replace(/^v/, ""), assets } };
  return releaseCache.data;
}

export async function info() {
  const local = localTela();
  let latest = null;
  let latestError = "";
  try {
    const rel = await latestRelease();
    const assetName = buildAssetName(local);
    const asset = rel.assets.find((a) => a.name === assetName);
    latest = { tag: rel.tag, version: rel.version, asset: assetName, assetBytes: asset?.size || 0, assetFound: Boolean(asset) };
  } catch (error) {
    latestError = String(error?.message || error);
  }
  const models = localModels();
  return {
    local,
    latest,
    latestError,
    updateAvailable: Boolean(latest && latest.version && local.version && latest.version !== local.version),
    models,
    missingModels: models.filter((m) => !m.present).length,
    state: publicState()
  };
}

/* ---------------- 后台更新任务 ---------------- */

const state = {
  running: false,
  done: false,
  error: "",
  phase: "",
  message: "",
  percent: 0,
  startedAt: 0,
  finishedAt: 0,
  log: []
};

function publicState() {
  return { ...state, log: state.log.slice(-120) };
}

function logLine(text) {
  const line = `[${new Date().toLocaleTimeString("zh-CN", { hour12: false })}] ${text}`;
  state.log.push(line);
  if (state.log.length > 300) state.log = state.log.slice(-200);
  state.message = text;
  console.log("  [tela-update]", text);
}

function setProgress(percent) {
  state.percent = Math.max(0, Math.min(100, Math.round(percent)));
}

function httpRequest(url, { method = "GET", headers = {}, timeoutMs = 60000 } = {}, redirects = 0) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith("https:") ? https : http;
    const req = mod.request(url, { method, headers: { "User-Agent": "h3desk-updater", ...headers }, timeout: timeoutMs }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirects > 6) return reject(new Error("重定向过多"));
        const next = new URL(res.headers.location, url).toString();
        resolve(httpRequest(next, { method, headers, timeoutMs }, redirects + 1));
        return;
      }
      resolve(res);
    });
    req.on("timeout", () => req.destroy(new Error("网络超时")));
    req.on("error", reject);
    req.end();
  });
}

async function getJson(url, timeoutMs) {
  const res = await httpRequest(url, { timeoutMs });
  const text = await new Promise((resolve, reject) => {
    const chunks = [];
    res.on("data", (c) => chunks.push(c));
    res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    res.on("error", reject);
  });
  if (res.statusCode >= 400) throw new Error(`HTTP ${res.statusCode}`);
  return JSON.parse(text);
}

async function getText(url, timeoutMs = 15000) {
  try {
    const res = await httpRequest(url, { timeoutMs });
    if (res.statusCode >= 400) return "";
    return await new Promise((resolve, reject) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      res.on("error", reject);
    });
  } catch {
    return "";
  }
}

function emitProgress(name, got, total) {
  const mb = (got / 1048576).toFixed(1);
  const totalMb = total ? (total / 1048576).toFixed(0) : "?";
  state.message = `下载 ${name} ${mb}/${totalMb} MB`;
  if (total) setProgress((got / total) * 100);
}

/** 带断点续传的流式下载，先写 .part 完成后再改名 */
async function downloadFile(url, dest, { expectSize = 0, name = "" } = {}) {
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const part = dest + ".part";
  let have = await fsp.stat(part).then((s) => s.size).catch(() => 0);
  if (expectSize && have === expectSize) {
    await fsp.rename(part, dest).catch(() => {});
    return expectSize;
  }
  const headers = {};
  if (have > 0) headers.Range = `bytes=${have}-`;
  let res = await httpRequest(url, { headers, timeoutMs: 120000 });
  if (res.statusCode === 416) {
    res.resume();
    await fsp.rm(part, { force: true });
    have = 0;
    res = await httpRequest(url, { timeoutMs: 120000 });
  }
  if (!res.statusCode || res.statusCode >= 400) {
    res.resume();
    throw new Error(`下载失败 HTTP ${res.statusCode}`);
  }
  const total = expectSize || (Number(res.headers["content-length"]) || 0) + (res.statusCode === 206 ? have : 0);
  const mode = res.statusCode === 206 && have > 0 ? "a" : "w";
  if (mode === "w") have = 0;
  const fd = fs.openSync(part, mode);
  let got = have;
  let lastEmit = 0;
  try {
    await new Promise((resolve, reject) => {
      res.on("data", (chunk) => {
        try {
          fs.writeSync(fd, chunk);
        } catch (error) {
          reject(error);
          res.destroy();
          return;
        }
        got += chunk.length;
        const now = Date.now();
        if (now - lastEmit > 500) {
          lastEmit = now;
          emitProgress(name, got, total);
        }
      });
      res.on("end", resolve);
      res.on("error", reject);
      res.on("aborted", () => reject(new Error("下载中断")));
    });
  } finally {
    fs.closeSync(fd);
  }
  emitProgress(name, got, total);
  const finalSize = fs.statSync(part).size;
  if (total && finalSize !== total) throw new Error(`下载体量不符 ${finalSize} != ${total}`);
  await fsp.rm(dest, { force: true });
  await fsp.rename(part, dest);
  return finalSize;
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash("sha256");
    const stream = fs.createReadStream(file);
    stream.on("data", (c) => h.update(c));
    stream.on("end", () => resolve(h.digest("hex")));
    stream.on("error", reject);
  });
}

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true, ...opts });
    let out = "";
    let err = "";
    child.stdout?.on("data", (c) => (out += c));
    child.stderr?.on("data", (c) => (err += c));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error(`${cmd} 退出码 ${code}：${(err || out).slice(-300)}`));
      resolve({ out, err });
    });
  });
}

async function fetchReleaseZip(rel, assetName) {
  const dir = path.join(DL_DIR, rel.tag);
  const zip = path.join(dir, assetName);
  const asset = rel.assets.find((a) => a.name === assetName);
  if (!asset) throw new Error(`发布里找不到 ${assetName}`);
  const existing = await fsp.stat(zip).then((s) => s.size).catch(() => 0);
  const orderedMirrors = await pickAssetMirrors(rel.tag);
  if (!existing || (asset.size && existing !== asset.size)) {
    let lastError = null;
    for (const mirror of orderedMirrors) {
      const url = mirror(rel.tag, assetName);
      try {
        logLine(`下载 tela ${rel.tag}（${assetName}）`);
        await fsp.rm(zip + ".part", { force: true });
        await downloadFile(url, zip, { expectSize: asset.size, name: `tela ${rel.tag}` });
        lastError = null;
        break;
      } catch (error) {
        lastError = error;
        logLine(`镜像失败：${String(error?.message || error)}`);
      }
    }
    if (lastError) throw lastError;
  } else {
    logLine(`已有 ${assetName}，跳过下载`);
  }
  // 有 SHA256SUMS 就校验一下
  for (const mirror of orderedMirrors) {
    try {
      const sums = await getText(mirror(rel.tag, "SHA256SUMS.txt"), 15000);
      const line = sums.split(/\r?\n/).find((l) => l.trim().endsWith(assetName));
      if (!line) continue;
      const want = line.trim().split(/\s+/)[0].toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(want)) continue;
      logLine("校验 SHA256…");
      const got = await sha256File(zip);
      if (got !== want) throw new Error("SHA256 校验失败");
      logLine("SHA256 校验通过");
      break;
    } catch (error) {
      logLine(`SHA256 校验跳过：${String(error?.message || error)}`);
      break;
    }
  }
  return zip;
}

const BIN_DIRS = ["bin", "lib", "assets", "presets", "include"];

async function installRelease(rel, zip, oldVersion) {
  const extractDir = path.join(path.dirname(zip), "extracted");
  await fsp.rm(extractDir, { recursive: true, force: true });
  await fsp.mkdir(extractDir, { recursive: true });
  logLine("解压 tela 发行包…");
  await run("tar", ["-xf", zip, "-C", extractDir]);
  if (!fs.existsSync(path.join(extractDir, "bin", "tela.exe"))) {
    throw new Error("解压后找不到 bin/tela.exe");
  }
  logLine("停止旧 tela 进程…");
  await killDaemon();
  await new Promise((r) => setTimeout(r, 1200));
  const stamp = oldVersion ? `v${oldVersion}` : `old-${Date.now()}`;
  for (const name of BIN_DIRS) {
    const src = path.join(extractDir, name);
    if (!fs.existsSync(src)) continue;
    const dst = path.join(TELA_ROOT, name);
    const backup = path.join(TELA_ROOT, `${name}.${stamp}`);
    if (fs.existsSync(dst)) {
      if (!fs.existsSync(backup)) {
        try {
          await fsp.rename(dst, backup);
        } catch {
          await fsp.cp(dst, backup, { recursive: true });
          await fsp.rm(dst, { recursive: true, force: true });
        }
      } else {
        await fsp.rm(dst, { recursive: true, force: true });
      }
    }
    await fsp.cp(src, dst, { recursive: true });
  }
  for (const f of ["LICENSE", "THIRD_PARTY_NOTICES.txt"]) {
    const src = path.join(extractDir, f);
    if (fs.existsSync(src)) await fsp.copyFile(src, path.join(TELA_ROOT, f)).catch(() => {});
  }
  versionCache = { at: 0, info: null };
  const local = localTela();
  if (!local.exists) throw new Error("替换后找不到 tela.exe");
  logLine(`tela 已更新到 ${rel.tag}（${local.version}）`);
}

async function fillModels() {
  const cfg = resolveConfig();
  const list = localModels();
  const missing = list.filter((m) => !m.present || (m.bytes && m.have !== m.bytes));
  if (!missing.length) {
    logLine("模型齐全，无需下载");
    return;
  }
  for (let i = 0; i < missing.length; i++) {
    const item = missing[i];
    const abs = path.join(cfg.modelsDir, item.rel);
    const base = await pickHfBase();
    const urls = [base, ...HF_BASES.filter((b) => b !== base)].map(
      (b) => `${b}/${item.repo}/resolve/main/${item.path}`
    );
    logLine(`补齐模型 ${path.basename(item.rel)}（${i + 1}/${missing.length}），源 ${base}`);
    let ok = false;
    let lastError = null;
    for (const url of urls) {
      for (let attempt = 1; attempt <= 2 && !ok; attempt++) {
        try {
          setProgress(0);
          await downloadFile(url, abs, { expectSize: item.bytes, name: path.basename(item.rel) });
          ok = true;
        } catch (error) {
          lastError = error;
          logLine(`第 ${attempt} 次失败：${String(error?.message || error)}`);
          await new Promise((r) => setTimeout(r, 4000));
        }
      }
      if (ok) break;
    }
    if (!ok) throw new Error(`模型 ${path.basename(item.rel)} 下载失败：${String(lastError?.message || lastError)}`);
  }
  logLine("模型补齐完成");
}

export function startUpdate() {
  if (state.running) return publicState();
  Object.assign(state, {
    running: true,
    done: false,
    error: "",
    phase: "check",
    message: "检查最新版本…",
    percent: 0,
    startedAt: Date.now(),
    finishedAt: 0,
    log: []
  });
  void (async () => {
    try {
      const local = localTela();
      let rel = null;
      try {
        rel = await latestRelease();
      } catch (error) {
        logLine(`查最新版本失败：${String(error?.message || error)}`);
      }
      if (rel) {
        const assetName = buildAssetName(local);
        const need = !local.exists || rel.version !== local.version;
        if (need) {
          state.phase = "tela";
          logLine(local.exists ? `发现新版本 ${rel.tag}（当前 ${local.version}），开始更新` : `本机没有 tela，安装 ${rel.tag}`);
          const zip = await fetchReleaseZip(rel, assetName);
          setProgress(100);
          await installRelease(rel, zip, local.version);
        } else {
          logLine(`tela 已是最新 ${local.version}`);
        }
      } else {
        logLine("连不上 GitHub 发布信息，跳过 tela 程序更新，继续检查模型");
      }
      state.phase = "models";
      await fillModels();
      state.phase = "done";
      state.done = true;
      state.percent = 100;
      logLine("全部完成");
    } catch (error) {
      state.error = String(error?.message || error);
      state.phase = "error";
      logLine(`失败：${state.error}`);
    } finally {
      state.running = false;
      state.finishedAt = Date.now();
    }
  })();
  return publicState();
}

export function updateStatus() {
  return publicState();
}
