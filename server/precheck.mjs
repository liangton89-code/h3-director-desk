// 启动自检：看这台机器缺什么——tela 引擎、试音运行时、ffmpeg、数据目录。
// 检查结果给界面用（GET /api/precheck），也可 `node scripts/precheck.mjs` 在终端跑。
import fsp from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import * as store from "./store.mjs";
import { FFMPEG, FFPROBE } from "./ffmpeg.mjs";
import * as tela from "./tela.mjs";

/** 试音的运行时（venv / 模型 / aicg3d_sparktts 包）都在这里 */
const SPARK_HOME = process.env.SPARK_HOME || path.join(store.ROOT, ".tts");
const SPARK_PARTS = [
  { label: "Python 环境", path: path.join(SPARK_HOME, "venv", "Scripts", "python.exe") },
  { label: "Spark-TTS 模型", path: path.join(SPARK_HOME, "models", "Spark-TTS-0.5B") },
  { label: "aicg3d_sparktts 包", path: path.join(SPARK_HOME, "lib", "aicg3d_sparktts") }
];

function run(cmd, args, timeoutMs = 8000) {
  return new Promise((resolve) => {
    let out = "";
    let done = false;
    const done_ = (code) => {
      if (done) return;
      done = true;
      resolve({ code, out });
    };
    let child;
    try {
      child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    } catch (error) {
      return done_(127);
    }
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      done_(124);
    }, timeoutMs);
    child.stdout?.on("data", (buf) => {
      out += String(buf);
    });
    child.stderr?.on("data", (buf) => {
      out += String(buf);
    });
    child.on("error", () => {
      clearTimeout(timer);
      done_(127);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done_(code ?? 0);
    });
  });
}

async function exists(target) {
  try {
    await fsp.access(target);
    return true;
  } catch {
    return false;
  }
}

/** 主检查：返回 { ok, checkedAt, checks: [{id, level, label, detail, fix}] } */
export async function runCheck() {
  const checks = [];
  const add = (level, id, label, detail, fix) => checks.push({ id, level, label, detail, fix });

  // 1) tela 引擎在不在 —— 没在跑不算错，出片/出图时工作台会自动拉起
  const telaState = await tela.status();
  if (telaState.ok) {
    add("ok", "tela", "tela 引擎已就绪", `${telaState.base} · ${telaState.gpu || "GPU 未知"} · 权重 ${telaState.checkpoint}`);
  } else {
    add(
      "warn",
      "tela",
      "tela 引擎没在跑",
      `试过 ${telaState.base}：${telaState.error}`,
      "出片 / 出图时会自动拉起；如果一直是这个错，检查 .tela/bin/tela.exe 和 .tela/models 下的权重"
    );
  }

  // 2) 试音运行时（venv + 模型 + 包）
  const missingSpark = [];
  for (const part of SPARK_PARTS) {
    if (!(await exists(part.path))) missingSpark.push(`${part.label}（${part.path}）`);
  }
  if (missingSpark.length === 0) add("ok", "spark", "试音运行时就绪", SPARK_HOME);
  else
    add(
      "error",
      "spark",
      "试音跑不起来",
      `缺：${missingSpark.join("；")}`,
      `这些文件应放在 ${SPARK_HOME} 下；重新从备份恢复，或设环境变量 SPARK_HOME 指向实际位置`
    );

  // 3) ffmpeg / ffprobe（切段、超分、抽帧、合成都靠它）
  const ff = await run(FFMPEG, ["-version"]);
  if (ff.code === 0) add("ok", "ffmpeg", "ffmpeg 可用", (ff.out.split("\n")[0] || "").trim());
  else
    add(
      "error",
      "ffmpeg",
      "ffmpeg 不可用",
      `跑 ${FFMPEG} -version 失败（退出码 ${ff.code}）`,
      "装 ffmpeg 并加进 PATH，或设环境变量 FFMPEG_PATH 指向 ffmpeg.exe"
    );
  const fp = await run(FFPROBE, ["-version"]);
  if (fp.code === 0) add("ok", "ffprobe", "ffprobe 可用", (fp.out.split("\n")[0] || "").trim());
  else
    add(
      "error",
      "ffprobe",
      "ffprobe 不可用",
      `跑 ${FFPROBE} -version 失败（退出码 ${fp.code}）`,
      "ffprobe 通常跟 ffmpeg 一起装；也可设环境变量 FFPROBE_PATH"
    );

  // 4) 数据目录能写吗
  try {
    const probe = path.join(store.DATA_DIR, `.write-test-${Date.now()}`);
    await fsp.mkdir(store.DATA_DIR, { recursive: true });
    await fsp.writeFile(probe, "ok", "utf8");
    await fsp.rm(probe, { force: true });
    add("ok", "data", "数据目录可写", store.DATA_DIR);
  } catch (error) {
    add("error", "data", "数据目录不可写", String(error?.message || error), "检查目录权限，或用环境变量 DIRECTOR_DATA 换一个可写目录");
  }

  return finish(checks);
}

let cache = { at: 0, value: null };

export async function getCheck({ refresh = false, maxAgeMs = 120000 } = {}) {
  if (!refresh && cache.value && Date.now() - cache.at < maxAgeMs) return cache.value;
  const value = await runCheck();
  cache = { at: Date.now(), value };
  return value;
}

export function cached() {
  return cache.value;
}

function finish(checks) {
  const errors = checks.filter((c) => c.level === "error");
  const warns = checks.filter((c) => c.level === "warn");
  return {
    ok: true,
    passed: errors.length === 0,
    checkedAt: new Date().toISOString(),
    summary: errors.length ? `缺 ${errors.length} 项` : warns.length ? `可用，${warns.length} 项提醒` : "全部通过",
    errors: errors.length,
    warns: warns.length,
    checks
  };
}
