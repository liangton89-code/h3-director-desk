// 本机配音：Fun-CosyVoice3-0.5B（零样本克隆 / 指令控制 / 多语种），跑在 VoiceStudio 已装好的
// cosy 虚拟环境里，只借它的代码和权重，不改它任何文件。
//
// 默认走 CPU：tela 出片时 16G 显存要吃到 14G+，配音放 CPU 就能和出片并行，
// 代价是 0.5B 在 CPU 上约 4 倍实时（5 秒台词约 20 秒）。
// 想快就设 DIRECTOR_COSY_DEVICE=gpu，但必须先停掉 tela daemon，否则 OOM。
//
// 协议：python 侧一行一个 JSON（见 server/voice_cosy.py），这里串行排队，模型只加载一次。
import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as tts from "./tts.mjs";
import { DATA_DIR } from "./store.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);

export const OUT_DIR = path.join(ROOT, "data", "out");
export const CHECKOUT = process.env.DIRECTOR_COSY_CHECKOUT || "D:\\VoiceStudio\\engines\\cosyvoice";
export const MODEL_DIR = process.env.DIRECTOR_COSY_MODEL
  || path.join(CHECKOUT, "pretrained_models", "Fun-CosyVoice3-0.5B");
export const PYTHON = process.env.DIRECTOR_COSY_PYTHON
  || "D:\\VoiceStudio\\.venvs\\cosy\\Scripts\\python.exe";
const SCRIPT = path.join(HERE, "voice_cosy.py");
const DEVICE = (process.env.DIRECTOR_COSY_DEVICE || "cpu").toLowerCase();
const TIMEOUT_MS = 20 * 60 * 1000;

// v3 权重自带两段提示音：zero_shot_prompt.wav 实测基频约 267 Hz（女声），
// cross_lingual_prompt.wav 约 149 Hz（男声）。不给参考音时以前一律用女声那段，
// 所以「设了男声却出女声」——这里按性别挑，并优先用 Spark 现造的底声（能分年龄/音高）。
export const DEFAULT_CLIPS = {
  female: path.join(CHECKOUT, "asset", "zero_shot_prompt.wav"),
  male: path.join(CHECKOUT, "asset", "cross_lingual_prompt.wav")
};
export const BASE_DIR = process.env.DIRECTOR_COSY_BASES || path.join(DATA_DIR, "voice-bases");
// 只用来定音色的中性短句，台词内容不参与克隆（走 cross_lingual，不传 ref_text）
const BASE_TEXT = "今天下了一场小雨，街上很安静。";

let child = null;
let buffer = "";
let queue = Promise.resolve();
let pending = null;
const log = [];

function remember(line) {
  log.push(`${new Date().toISOString().slice(11, 19)} ${line}`);
  if (log.length > 120) log.shift();
}

function ensureWorker() {
  if (child && !child.killed) return child;
  const env = {
    ...process.env,
    PYTHONUTF8: "1",
    PYTHONIOENCODING: "utf-8",
    COSY_CHECKOUT: CHECKOUT,
    COSY_MODEL: MODEL_DIR
  };
  // 显式空串 = 让 torch 看不见 CUDA，模型就会走 CPU 分支
  if (DEVICE !== "gpu") env.CUDA_VISIBLE_DEVICES = "";
  child = spawn(PYTHON, ["-u", SCRIPT], { cwd: ROOT, env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  buffer = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line) handleLine(line);
      index = buffer.indexOf("\n");
    }
  });
  child.stderr.on("data", (chunk) => {
    for (const line of String(chunk).split("\n")) {
      const text = line.trim();
      if (!text) continue;
      // 只留关键行，torch/tqdm 的进度条别刷进来
      if (/error|Error|Traceback|rtf|speech len|OOM|CUDA/i.test(text)) remember(text.slice(0, 300));
    }
  });
  child.on("exit", (code) => {
    child = null;
    if (pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error(`配音进程退出了（code=${code}）`));
      pending = null;
    }
    remember(`worker exit code=${code}`);
  });
  child.on("error", (error) => {
    child = null;
    if (pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      pending = null;
    }
    remember(`worker error ${error.message}`);
  });
  return child;
}

function handleLine(line) {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.op === "progress" || msg.op === "ready") {
    if (msg.op === "ready") remember(`ready ${msg.model || ""}`);
    return;
  }
  const item = pending;
  pending = null;
  if (!item) return;
  clearTimeout(item.timer);
  if (msg.op === "error") item.reject(new Error(`${msg.stage || "cosy"}：${msg.message}`));
  else item.resolve(msg);
}

function call(payload) {
  const run = () => new Promise((resolve, reject) => {
    const proc = ensureWorker();
    const item = { resolve, reject, timer: null };
    item.timer = setTimeout(() => {
      if (pending === item) pending = null;
      reject(new Error("配音超时（20 分钟没有回话）"));
    }, TIMEOUT_MS);
    pending = item;
    proc.stdin.write(`${JSON.stringify(payload)}\n`, "utf8");
  });
  const next = queue.then(run, run);
  queue = next.then(() => {}, () => {});
  return next;
}

/** 预热：把权重先载进来，第一条台词就不用等那 30 秒加载。 */
export async function warm() {
  await call({ op: "preload" });
  return { ok: true, device: DEVICE, model: path.basename(MODEL_DIR) };
}

const GENDER_CN = { male: "男声", female: "女声" };
const AGE_CN = {
  child: "儿童",
  teenager: "少年",
  young_adult: "青年",
  adult: "成年",
  middle_age: "中年",
  elder: "老年"
};
const PITCH_CN = { very_low: "声音很低沉", low: "声音低沉", medium: "音高适中", high: "音高偏高", very_high: "声音很清亮偏高" };
const PACE_CN = { slow: "语速偏慢", natural: "语速自然", fast: "语速偏快" };
const PACE_SPEED = { slow: 0.9, natural: 1, fast: 1.12 };

/** 把资产上那四个档位 + 音色描述拼成 CosyVoice 的自然语言指令。 */
export function instructFromVoice(voice = {}) {
  const who = `${AGE_CN[voice.age] || ""}${GENDER_CN[voice.gender] || ""}`;
  const bits = [];
  if (who) bits.push(`用${who}说话`);
  const desc = String(voice.desc || "").trim();
  // 音色描述里通常已经写了高低冷暖，就不再叠一句音高，免得「声音低沉，音色低沉沙哑」
  if (desc) bits.push(`音色${desc}`);
  else if (PITCH_CN[voice.pitch]) bits.push(PITCH_CN[voice.pitch]);
  if (PACE_CN[voice.pace]) bits.push(PACE_CN[voice.pace]);
  if (!bits.length) return "";
  return `${bits.join("，")}。吐字清楚，像真人对着镜头说话。`;
}

function paceSpeed(voice = {}) {
  return PACE_SPEED[voice.pace] || 1;
}

function normalizeGender(voice = {}) {
  if (voice.gender === "male" || voice.gender === "female") return voice.gender;
  const desc = String(voice.desc || "");
  if (/男|汉|叔|哥|爷/.test(desc)) return "male";
  if (/女|姐|妹|娘|嫂/.test(desc)) return "female";
  return "female";
}

/**
 * 给「没设参考音」的角色造一段底声：Spark-TTS 按性别/年龄/音高现造 16 kHz 短句，
 * 缓存到 data/voice-bases/<性别-年龄-音高>.wav，之后永远复用；CosyVoice 拿它当 ref_audio 克隆。
 * Spark 没装就退回权重自带的同性提示音（只有性别对，年龄/音高不分）。
 */
export async function ensureBaseRef(voice = {}) {
  const gender = normalizeGender(voice);
  const age = String(voice.age || "adult");
  const pitch = String(voice.pitch || "medium");
  const key = `${gender}-${age}-${pitch}`;
  const abs = path.join(BASE_DIR, `${key}.wav`);
  if (fs.existsSync(abs)) return { path: abs, key, generated: false, fallback: false };

  if (tts.available()) {
    try {
      await fsp.mkdir(BASE_DIR, { recursive: true });
      await tts.synth({
        text: BASE_TEXT,
        voice: { gender, age, pitch, pace: "natural", desc: "" },
        outPath: abs
      });
      remember(`base voice built ${key}`);
      // 底声只是中间产物，Spark 的权重别一直占着显存
      tts.unload();
      return { path: abs, key, generated: true, fallback: false };
    } catch (error) {
      remember(`base voice failed ${key}: ${String(error?.message || error).slice(0, 160)}`);
      tts.unload();
    }
  }
  const clip = DEFAULT_CLIPS[gender] || DEFAULT_CLIPS.female;
  return { path: clip, key: `${gender}-default`, generated: false, fallback: true };
}

/** 按音色档位出 N 条候选：同一套指令，只换种子（听感上仍有差别）。 */
export function candidates(voice = {}, count = 3) {
  const n = Math.max(1, Math.min(4, Number(count) || 3));
  const instruct = instructFromVoice(voice);
  const speed = paceSpeed(voice);
  return Array.from({ length: n }, (_, i) => ({
    id: `cosy-${i + 1}`,
    label: `版本 ${i + 1}`,
    engine: "cosy",
    seed: i + 1,
    instruct,
    speed
  }));
}

/**
 * 合一句 / 一段台词，返回 {file, abs, url, sec, seconds, device}。
 * refAudio：参考音色 wav（本地路径），配合 refText 走零样本克隆；不传就用上游示例音色。
 * instruct：自然语言指令（如「用低沉沙哑的中年男声，语速偏慢」），v3 支持。
 * outPath：指定落盘路径（资产试音要存进该资产自己的目录），不传就落 data/out。
 */
export async function speak({ text, refAudio, refText, instruct, speed, seed, outPath } = {}) {
  const line = String(text || "").trim();
  if (!line) throw new Error("台词是空的");
  let abs;
  let file;
  if (outPath) {
    abs = path.resolve(String(outPath));
    file = path.basename(abs);
    await fsp.mkdir(path.dirname(abs), { recursive: true });
  } else {
    await fsp.mkdir(OUT_DIR, { recursive: true });
    const stamp = Date.now().toString(36);
    file = `voice-${stamp}.wav`;
    abs = path.join(OUT_DIR, file);
  }
  await fsp.rm(abs, { force: true });
  const started = Date.now();
  const msg = await call({
    op: "synth",
    text: line,
    out: abs,
    ...(refAudio ? { ref_audio: String(refAudio) } : {}),
    ...(refText ? { ref_text: String(refText) } : {}),
    ...(instruct ? { instruct: String(instruct) } : {}),
    ...(Number.isFinite(Number(speed)) && Number(speed) > 0 ? { speed: Number(speed) } : {}),
    ...(Number.isFinite(Number(seed)) ? { seed: Number(seed) } : {})
  });
  const inOut = path.dirname(abs) === OUT_DIR;
  return {
    file,
    abs,
    // 落在 data/out 的才走 /api/gen/file；资产目录里的由调用方自己拼 media url
    url: inOut ? `/api/gen/file/${encodeURIComponent(file)}` : "",
    sec: Number(msg.sec) || null,
    seconds: Math.round((Date.now() - started) / 100) / 10,
    device: DEVICE,
    engine: "cosyvoice3-0.5b"
  };
}

export async function status() {
  let python = false;
  let weights = false;
  try { await fsp.access(PYTHON); python = true; } catch { python = false; }
  try { await fsp.access(path.join(MODEL_DIR, "llm.pt")); weights = true; } catch { weights = false; }
  return {
    ok: python && weights,
    running: Boolean(child && !child.killed),
    device: DEVICE,
    python,
    weights,
    model: path.basename(MODEL_DIR),
    pythonPath: PYTHON,
    log: log.slice(-15)
  };
}

export function shutdown() {
  if (child && !child.killed) {
    try { child.stdin.write(`${JSON.stringify({ op: "quit" })}\n`); } catch { /* 忽略 */ }
    setTimeout(() => { try { child?.kill(); } catch { /* 忽略 */ } }, 1500).unref?.();
  }
  child = null;
}

process.on("exit", shutdown);
process.on("SIGINT", () => { shutdown(); process.exit(0); });
