// ffmpeg 相关的公共动作：抽单帧、抽尾帧、拼接、探测尺寸。index.mjs 与 jobs.mjs 共用。
import { spawn } from "node:child_process";
import path from "node:path";

export const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
export const FFPROBE = process.env.FFPROBE_PATH || path.join(path.dirname(FFMPEG), process.platform === "win32" ? "ffprobe.exe" : "ffprobe");

export function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(FFMPEG, args, { windowsHide: true });
    let stderr = "";
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", (error) =>
      reject(new Error(`调用 ffmpeg 失败（${FFMPEG}）：${error.message}。可用环境变量 FFMPEG_PATH 指定可执行文件。`))
    );
    child.on("close", (code) =>
      code === 0 ? resolve(stderr) : reject(new Error(`ffmpeg 退出码 ${code}：${stderr.slice(-400)}`))
    );
  });
}

/** 从视频的第 at 秒抽一张图 */
export function extractFrame(videoAbs, outAbs, at) {
  return runFfmpeg(["-y", "-ss", String(at), "-i", videoAbs, "-frames:v", "1", "-q:v", "2", outAbs]);
}

/** 从视频末尾抽一帧（尾帧承接用） */
export function extractTail(videoAbs, outAbs) {
  return runFfmpeg(["-y", "-sseof", "-0.35", "-i", videoAbs, "-update", "1", "-frames:v", "1", "-q:v", "2", outAbs]);
}

/** 读视频的分辨率（超分前后对比、卡片上显示用）；读不到就返回 0 */
export function probeSize(videoAbs) {
  return new Promise((resolve) => {
    const child = spawn(
      FFPROBE,
      ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", videoAbs],
      { windowsHide: true }
    );
    let out = "";
    child.stdout.on("data", (d) => (out += d.toString()));
    child.on("error", () => resolve({ width: 0, height: 0 }));
    child.on("close", () => {
      const [w, h] = String(out).trim().split(",").map((n) => Number(n) || 0);
      resolve({ width: w, height: h });
    });
  });
}

/** 这条媒体有没有音轨 */
export function probeHasAudio(absPath) {
  return new Promise((resolve) => {
    const child = spawn(
      FFPROBE,
      ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_type", "-of", "csv=p=0", absPath],
      { windowsHide: true }
    );
    let out = "";
    child.stdout.on("data", (d) => (out += d.toString()));
    child.on("error", () => resolve(false));
    child.on("close", () => resolve(String(out).trim().length > 0));
  });
}

/** 读音频/视频的时长（秒）；读不到返回 0 */
export function probeDuration(absPath) {
  return new Promise((resolve) => {
    const child = spawn(
      FFPROBE,
      ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", absPath],
      { windowsHide: true }
    );
    let out = "";
    child.stdout.on("data", (d) => (out += d.toString()));
    child.on("error", () => resolve(0));
    child.on("close", () => resolve(Number(String(out).trim()) || 0));
  });
}
