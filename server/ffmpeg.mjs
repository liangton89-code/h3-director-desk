// ffmpeg 相关的公共动作：抽单帧、抽尾帧、拼接。index.mjs 与 jobs.mjs 共用。
import { spawn } from "node:child_process";

export const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";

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
