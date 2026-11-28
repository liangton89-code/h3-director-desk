/**
 * 剪辑台：把若干「源片段区间」按顺序拼成一条。
 *
 * 一个 clip = { src, from, to }，src 是本镜头某个版本（预览/超分/成品）的相对路径。
 * 渲染流程：
 *   1. 每段先统一成同一分辨率/帧率/音频参数，落成临时文件（没音轨的补静音）；
 *   2. 相邻段之间按 transition 秒数做交叉淡化，否则直接拼。
 * 全程重编码，所以输出一定能播，代价是慢一点（几秒的片段通常几秒到十几秒）。
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { runFfmpeg, probeDuration, probeSize, probeHasAudio } from "./ffmpeg.mjs";

const FPS = 24;

/** 把秒数夹到合理范围 */
function clamp(n, min, max) {
  const value = Number(n);
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/** 单个片段：裁出 [from, to]，统一成 width×height、FPS 帧率、aac 48k 双声道 */
async function normalizeClip(clip, index, { srcAbs, dir, width, height }) {
  const total = await probeDuration(srcAbs).catch(() => 0);
  const from = clamp(clip.from ?? 0, 0, total > 0 ? Math.max(0, total - 0.1) : 60);
  const to = clamp(clip.to ?? from + 5, from + 0.2, total > 0 ? total : from + 30);
  const seconds = Math.round((to - from) * 1000) / 1000;
  const hasAudio = await probeHasAudio(srcAbs).catch(() => false);
  const out = path.join(dir, `${String(index + 1).padStart(2, "0")}.mp4`);

  const filter =
    `[0:v]scale=${width}:${height}:force_original_aspect_ratio=decrease,` +
    `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${FPS},format=yuv420p[v]`;

  const args = ["-y", "-ss", String(from), "-t", String(seconds), "-i", srcAbs];
  if (hasAudio) {
    args.push(
      "-filter_complex", filter,
      "-map", "[v]", "-map", "0:a:0",
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
      "-c:a", "aac", "-ar", "48000", "-ac", "2", "-shortest", out
    );
  } else {
    args.push(
      "-f", "lavfi", "-t", String(seconds), "-i", "anullsrc=r=48000:cl=stereo",
      "-filter_complex", filter,
      "-map", "[v]", "-map", "1:a:0",
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
      "-c:a", "aac", "-ar", "48000", "-ac", "2", "-shortest", out
    );
  }
  await runFfmpeg(args);
  return { file: out, seconds };
}

/** 无缝直拼（没有转场时用，最快最稳） */
async function concatCopy(files, listFile, outAbs) {
  await fsp.writeFile(listFile, files.map((file) => `file '${file.replace(/'/g, "'\\''")}'`).join("\n"), "utf8");
  await runFfmpeg(["-y", "-f", "concat", "-safe", "0", "-i", listFile, "-c", "copy", outAbs]);
}

/** 交叉淡化拼接（转场 > 0 时用） */
async function concatWithFade(files, secondsList, fade, outAbs) {
  const inputs = files.flatMap((file) => ["-i", file]);
  let filter = "";
  let vLabel = "0:v";
  let aLabel = "0:a";
  let offset = 0;
  for (let i = 1; i < files.length; i += 1) {
    offset += secondsList[i - 1] - fade;
    const nextV = `v${i}`;
    const nextA = `a${i}`;
    filter +=
      `[${vLabel}][${i}:v]xfade=transition=fade:duration=${fade}:offset=${Math.max(0, offset).toFixed(3)}[${nextV}];`;
    filter += `[${aLabel}][${i}:a]acrossfade=d=${fade}[${nextA}];`;
    vLabel = nextV;
    aLabel = nextA;
  }
  filter = filter.replace(/;$/, "");
  await runFfmpeg([
    "-y", ...inputs,
    "-filter_complex", `${filter};[${vLabel}]format=yuv420p[vout]`,
    "-map", "[vout]", "-map", `[${aLabel}]`,
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-ar", "48000", "-ac", "2", outAbs
  ]);
}

/**
 * 渲染一条剪辑。
 * @param {object} opts
 * @param {Array<{src:string, from:number, to:number}>} opts.clips
 * @param {number} opts.fade 转场秒数（0 = 直拼）
 * @param {(rel:string) => string} opts.resolve 相对路径 → 绝对路径
 * @param {string} opts.dir 临时目录
 * @param {string} opts.outAbs 输出文件
 */
export async function renderEdit({ clips, fade = 0, resolve, dir, outAbs }) {
  if (!Array.isArray(clips) || clips.length === 0) throw new Error("剪辑台是空的，先加片段");
  await fsp.mkdir(dir, { recursive: true });

  // 统一尺寸：以第一段为基准（读不到就给 1216×704）
  const firstAbs = resolve(clips[0].src);
  const size = await probeSize(firstAbs).catch(() => ({ width: 0, height: 0 }));
  const width = Math.max(64, Math.round((size.width || 1216) / 2) * 2);
  const height = Math.max(64, Math.round((size.height || 704) / 2) * 2);

  const temps = [];
  const secondsList = [];
  try {
    for (let index = 0; index < clips.length; index += 1) {
      const clip = clips[index];
      const srcAbs = resolve(clip.src);
      if (!fs.existsSync(srcAbs)) throw new Error(`第 ${index + 1} 段的源文件不在了`);
      const done = await normalizeClip(clip, index, { srcAbs, dir, width, height });
      temps.push(done.file);
      secondsList.push(done.seconds);
    }

    const effectFade = clamp(fade, 0, 1);
    const shortest = Math.min(...secondsList);
    const safeFade = effectFade > 0 && secondsList.length > 1 && shortest > effectFade * 2 + 0.2 ? effectFade : 0;

    if (safeFade > 0) {
      await concatWithFade(temps, secondsList, safeFade, outAbs);
    } else {
      await concatCopy(temps, path.join(dir, "list.txt"), outAbs);
    }

    const probed = await probeSize(outAbs).catch(() => ({ width: 0, height: 0 }));
    const duration = await probeDuration(outAbs).catch(() => 0);
    return {
      width: probed.width || width,
      height: probed.height || height,
      seconds: Math.round(duration * 100) / 100,
      fade: safeFade,
      clips: clips.length
    };
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
