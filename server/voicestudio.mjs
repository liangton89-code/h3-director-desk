// VoiceStudio 配音通道：直接调机上的 VoiceStudio 后端（默认 http://127.0.0.1:3900），
// 用它的 OpenAI 兼容接口 /v1/audio/speech 出音，音色就用 VoiceStudio 里已经建好的音色档案（profile）。
//
// 和 cosy.mjs 的区别：
//   cosy.mjs   自己拉 python sidecar，借 VoiceStudio 装的 CosyVoice 权重，跑 CPU；
//   本文件     不拉进程，直接借 VoiceStudio 正在跑的服务，音色、引擎、语速都在那边管，
//             代价是 VoiceStudio 得开着（关了就连不上，自动退回 cosy / spark）。
import fsp from "node:fs/promises";
import path from "node:path";

export const BASE_URL = (process.env.VOICESTUDIO_URL || "http://127.0.0.1:3900").replace(/\/+$/, "");
const MODEL = process.env.VOICESTUDIO_MODEL || ""; // 空 = 用它在跑的引擎
const TIMEOUT_MS = Number(process.env.VOICESTUDIO_TIMEOUT_MS) || 20 * 60 * 1000;
const PROBE_MS = 6000;

async function request(pathname, { method = "GET", body, timeout = TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(`${BASE_URL}${pathname}`, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal
    });
    return res;
  } finally {
    clearTimeout(timer);
  }
}

/** WAV 头里读采样率 / 声道 / 位深，算时长；非 WAV 返回 0。 */
function wavSeconds(buffer) {
  if (buffer.length < 44 || buffer.toString("ascii", 0, 4) !== "RIFF") return 0;
  let offset = 12;
  let sampleRate = 0;
  let channels = 0;
  let bits = 0;
  let dataBytes = 0;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString("ascii", offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (id === "fmt ") {
      channels = buffer.readUInt16LE(start + 2);
      sampleRate = buffer.readUInt32LE(start + 4);
      bits = buffer.readUInt16LE(start + 14);
    } else if (id === "data") {
      dataBytes = Math.min(size, buffer.length - start);
      break;
    }
    offset = start + size + (size % 2);
  }
  if (!sampleRate || !channels || !bits) return 0;
  return Math.round((dataBytes / (sampleRate * channels * (bits / 8))) * 100) / 100;
}

/** VoiceStudio 在不在、在跑哪个引擎。连不上就是 ok:false，不抛。 */
export async function status() {
  try {
    const res = await request("/health", { timeout: PROBE_MS });
    if (!res.ok) {
      return { ok: false, reachable: true, error: `HTTP ${res.status}` };
    }
    const health = await res.json().catch(() => ({}));
    let engine = health.engine || "";
    let engineName = "";
    try {
      const meta = await request("/engines/tts", { timeout: PROBE_MS });
      if (meta.ok) {
        const data = await meta.json();
        engine = data.active || engine;
        const hit = (data.backends || []).find((b) => b.id === engine);
        engineName = hit?.display_name || "";
      }
    } catch {
      /* 引擎详情拿不到不影响出音 */
    }
    return {
      ok: true,
      reachable: true,
      baseUrl: BASE_URL,
      version: health.version || "",
      device: health.device || "",
      engine,
      engineName
    };
  } catch (error) {
    return {
      ok: false,
      reachable: false,
      baseUrl: BASE_URL,
      error: String(error?.message || error)
    };
  }
}

/** VoiceStudio 里的音色：profile = 自己建的音色档案，alias = OpenAI 通用别名（都落到引擎默认音）。 */
export async function voices() {
  const res = await request("/v1/audio/voices", { timeout: PROBE_MS * 2 });
  if (!res.ok) throw new Error(`VoiceStudio 取音色列表失败：HTTP ${res.status}`);
  const data = await res.json();
  const list = Array.isArray(data?.voices) ? data.voices : [];
  return list.map((v) => ({
    id: String(v.voice_id || v.id || ""),
    name: String(v.name || v.voice_id || ""),
    type: String(v.type || ""),
    description: String(v.description || "")
  })).filter((v) => v.id);
}

/**
 * 合成一句，落盘到 outPath（wav）。
 * voice：VoiceStudio 的音色档案 id 或名字；不传就用引擎默认音。
 */
export async function speak({ text, voice, instruct, speed, seed, language, outPath } = {}) {
  const input = String(text || "").trim();
  if (!input) throw new Error("台词是空的");
  if (!outPath) throw new Error("缺少 outPath");
  const body = {
    input,
    voice: String(voice || "default"),
    response_format: "wav",
    ...(MODEL ? { model: MODEL } : {}),
    ...(instruct ? { instruct: String(instruct) } : {}),
    ...(Number.isFinite(Number(speed)) && Number(speed) > 0 ? { speed: Number(speed) } : {}),
    ...(Number.isFinite(Number(seed)) ? { seed: Number(seed) } : {}),
    ...(language ? { language: String(language) } : {})
  };
  const started = Date.now();
  let res;
  try {
    res = await request("/v1/audio/speech", { method: "POST", body });
  } catch (error) {
    throw new Error(`连不上 VoiceStudio（${BASE_URL}）：${String(error?.message || error)}`);
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`VoiceStudio 合成失败（HTTP ${res.status}）${detail ? `：${detail.slice(0, 300)}` : ""}`);
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  await fsp.mkdir(path.dirname(outPath), { recursive: true });
  await fsp.writeFile(outPath, buffer);
  return {
    bytes: buffer.length,
    sec: wavSeconds(buffer),
    seconds: Math.round((Date.now() - started) / 100) / 10,
    engine: "voicestudio",
    voice: body.voice
  };
}

export const SOURCE = "voicestudio";
