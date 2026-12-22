// 试音：本地 Spark-TTS 0.5B（跑在本机，不出网、不需要 Key）。
// 玩法：第一次出 N 条候选 → 人听 → 选中一条「设为参考音」，之后出片时 tela 拿那段音频当音色引用。
//
// 为什么不用 edge-tts：它是微软在线音色，断网就没了，而且音色是固定的六个。
// Spark-TTS 能按性别/年龄/音高/语速四个档位「造」声线，正好对上资产上存的那四个档位。
//
// 慢在哪：Spark-TTS 冷启要装 3.7 GB 权重（约 15 秒），一句 3–5 秒的样音要约 30 秒。
// 所以这里让 Python 侧常驻（server/spark_worker.py），模型只加载一次；
// 空闲 3 分钟后 worker 自己把权重从显存卸掉，好把卡让给 tela 出片。
import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
// Spark-TTS 运行时（venv + 模型 + aicg3d_sparktts 包）现在都放在工作台自己的 .tts 目录下，
// 试音运行在工作台自己的 .tts 目录下。
const SPARK_HOME = process.env.SPARK_HOME || path.join(ROOT, ".tts");
const PYTHON = process.env.SPARK_PYTHON || path.join(SPARK_HOME, "venv", "Scripts", "python.exe");
const WORKER = path.join(HERE, "spark_worker.py");
const TIMEOUT_MS = 15 * 60 * 1000;

// 和 voice.mjs 里那四档一一对应（H3 的 voice_state 用的也是这套 token）
const AGE_TO_SPARK = {
  child: "Child",
  teenager: "Teenager",
  young_adult: "Youth-Adult",
  adult: "Youth-Adult",
  middle_age: "Middle-aged",
  elder: "Elderly"
};
const PITCH_TO_SPARK = {
  very_low: "very_low",
  low: "low",
  medium: "moderate",
  high: "high",
  very_high: "very_high"
};
const PACE_TO_SPARK = { slow: "low", natural: "moderate", fast: "high" };

let child = null;
let buffer = "";
let queue = Promise.resolve();
const waiting = [];

function failAll(error) {
  while (waiting.length) {
    const item = waiting.shift();
    clearTimeout(item.timer);
    item.reject(error);
  }
}

function ensureWorker() {
  if (child && !child.killed) return child;
  child = spawn(PYTHON, ["-u", WORKER], {
    cwd: ROOT,
    windowsHide: true,
    env: {
      ...process.env,
      // 不设这两个，Node 写进来的 UTF-8 会被 Python 按 cp936 解成乱码，Spark 的分词器直接报
      // “TextEncodeInput must be Union[TextInputSequence, …]”
      PYTHONUTF8: "1",
      PYTHONIOENCODING: "utf-8",
      SPARK_HOME,
      AICG3D_SPARK_TTS_MODEL: process.env.AICG3D_SPARK_TTS_MODEL || path.join(SPARK_HOME, "models", "Spark-TTS-0.5B"),
      SPARK_IDLE_SECONDS: process.env.SPARK_IDLE_SECONDS || "180"
    }
  });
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
  // stderr 是 tqdm / transformers 的加载日志，留着方便排障但不进业务流
  child.stderr.on("data", () => {});
  child.on("exit", (code) => {
    child = null;
    buffer = "";
    failAll(new Error(`本地试音进程退出了（code=${code}）`));
  });
  child.on("error", (error) => {
    child = null;
    failAll(error);
  });
  return child;
}

function handleLine(line) {
  let data;
  try {
    data = JSON.parse(line);
  } catch {
    return;
  }
  if (data.event) return; // ready / idle-unload 这类通知，不对应任何请求
  const item = waiting.shift();
  if (!item) return;
  clearTimeout(item.timer);
  if (data.ok) item.resolve(data);
  else item.reject(new Error(`本地试音失败：${data.error || "未知错误"}`));
}

/** 串行发一条指令：Spark 一次只该合成一句，并发会把显存撑爆。 */
function call(message) {
  const run = () =>
    new Promise((resolve, reject) => {
      const proc = ensureWorker();
      const item = { resolve, reject, timer: null };
      item.timer = setTimeout(() => {
        const index = waiting.indexOf(item);
        if (index >= 0) waiting.splice(index, 1);
        reject(new Error("本地试音超时（15 分钟没有回话）"));
      }, TIMEOUT_MS);
      waiting.push(item);
      proc.stdin.write(`${JSON.stringify(message)}\n`, "utf8");
    });
  const next = queue.then(run, run);
  queue = next.then(
    () => {},
    () => {}
  );
  return next;
}

/** 让 worker 把模型从显存卸掉（出片前调用，把卡让给 tela）。 */
export async function unload() {
  if (!child) return;
  await call({ cmd: "unload" }).catch(() => {});
}

/** Spark-TTS 运行时在不在（CosyVoice 缺参考音时用它造底声）。 */
export function available() {
  try {
    return fs.existsSync(PYTHON);
  } catch {
    return false;
  }
}

function guessGender(voice) {  if (voice.gender === "male" || voice.gender === "female") return voice.gender;
  const desc = String(voice.desc || "");
  if (/男/.test(desc)) return "male";
  if (/女/.test(desc)) return "female";
  return "female";
}

function sparkParams(voice = {}) {
  return {
    gender: guessGender(voice),
    age: AGE_TO_SPARK[voice.age] || "Youth-Adult",
    pitch: PITCH_TO_SPARK[voice.pitch] || "moderate",
    speed: PACE_TO_SPARK[voice.pace] || "moderate"
  };
}

/** 按音色四档出一组候选：同一套声线参数，只换种子（听感上仍有差别）。 */
export function candidates(voice = {}, count = 3) {
  const n = Math.max(1, Math.min(4, Number(count) || 3));
  const spark = sparkParams(voice);
  return Array.from({ length: n }, (_, i) => ({
    id: `spark-${i + 1}`,
    label: `版本 ${i + 1}`,
    seed: i + 1,
    spark
  }));
}

/** 已绑定就沿用绑定那条的参数，否则按资产描述现算一条。 */
export function resolve(voice = {}) {
  const bound = voice.tts;
  if (bound && bound.spark) {
    return {
      id: bound.id || "spark-1",
      label: bound.label || "绑定音色",
      seed: Number.isInteger(bound.seed) ? bound.seed : 1,
      spark: bound.spark
    };
  }
  return candidates(voice, 1)[0];
}

/** 合一句到 outPath（wav，16 kHz 单声道 PCM16）。 */
export async function synth({ text, voice, pick, outPath }) {
  const choice = pick && pick.spark ? pick : resolve(voice || {});
  await fsp.mkdir(path.dirname(outPath), { recursive: true });
  await fsp.rm(outPath, { force: true });
  const result = await call({
    cmd: "synth",
    text,
    gender: choice.spark.gender,
    age: choice.spark.age,
    pitch: choice.spark.pitch,
    speed: choice.spark.speed,
    seed: Number.isInteger(choice.seed) ? choice.seed : 1,
    out: outPath
  });
  const stat = await fsp.stat(outPath);
  return { bytes: stat.size, seconds: Number(result.seconds) || 0, sampleRate: Number(result.sampleRate) || 16000 };
}

/** 服务退出时别留孤儿进程（它会占着显存）。 */
export function shutdown() {
  if (child && !child.killed) child.kill();
  child = null;
}

process.on("exit", shutdown);
process.on("SIGINT", () => {
  shutdown();
  process.exit(0);
});

export const SOURCE = "spark-tts";
