// 自己出图：走 tela 的 /v1/images/generations（与出片共用同一套 H3 权重），只依赖本机。
import fs from "node:fs/promises";
import path from "node:path";
import * as tela from "./tela.mjs";
import { DATA_DIR, newId } from "./store.mjs";

export const OUT_DIR = path.join(DATA_DIR, "out");
const SIZES = {
  "1:1": [1024, 1024],
  "16:9": [1344, 768],
  "9:16": [768, 1344],
  "4:3": [1152, 864],
  "3:4": [864, 1152],
  "3:2": [1216, 832],
  "2:3": [832, 1216]
};

/** 出一张图，等到落盘，返回 {file, abs, url, width, height, seconds}。
 *  refs 非空时就是图生图：参考图按顺序对应提示词里的 <Picture 1> / <Picture 2>…（路径或 路径:尺寸）。 */
export async function image({ prompt, aspect = "16:9", negative = "", seed, steps, refs = [] } = {}) {
  const text = String(prompt || "").trim();
  if (!text) throw new Error("提示词是空的");
  const [width, height] = SIZES[aspect] || SIZES["16:9"];
  const useSeed = Number.isFinite(seed) ? seed & 0xffffffff : Math.floor(Math.random() * 1e9);
  const started = Date.now();

  await fs.mkdir(OUT_DIR, { recursive: true });
  const id = newId("img");
  const file = `${id}.png`;
  const abs = path.join(OUT_DIR, file);

  // tela 没有 negative_prompt 字段，负向词只能并进正向提示词里
  const merged = String(negative || "").trim() ? `${text}。不要：${String(negative).trim()}` : text;
  await tela.image({ prompt: merged, width, height, seed: useSeed, steps: Number(steps) || 0, refs, out: abs });

  return {
    file,
    abs,
    url: `/api/gen/file/${encodeURIComponent(file)}`,
    width,
    height,
    seconds: Math.round((Date.now() - started) / 100) / 10
  };
}

/**
 * 图生视频：把垫进来的图（第一张当首帧）交给 tela 的 H3 视频链，出一条 mp4 落到 data/out。
 * refs 的顺序就是提示词里的 <Picture 1> / <Picture 2>…，第一张必须是片子的起点。
 * 时长按内容给（3–15 秒），tela 会就近取它认的帧数档位。
 */
export async function video({ prompt, aspect = "16:9", seconds = 5, refs = [], seed, steps, sampler, cfg, audio } = {}) {
  const text = String(prompt || "").trim();
  if (!refs.length) throw new Error("图生视频至少要一张图（这张图就是首帧）");
  const sec = Math.min(15, Math.max(3, Number(seconds) || 5));
  const { width, height } = tela.sizeFor(aspect);
  const useSeed = Number.isInteger(seed) && seed >= 0 ? seed & 0xffffffff : Math.floor(Math.random() * 1e9);
  const useSampler = String(sampler || "lcm");

  await fs.mkdir(OUT_DIR, { recursive: true });
  const id = newId("vid");
  const file = `${id}.mp4`;
  const abs = path.join(OUT_DIR, file);
  const started = Date.now();

  const result = await tela.render({
    prompt: text,
    out: abs,
    refs,
    width,
    height,
    frames: tela.framesFor(sec),
    audio: String(audio || "generate"),
    sampler: useSampler,
    // 和出片同口径：lcm 4 步就够，euler 要 25 步才收得住
    steps: Number(steps) || (useSampler === "lcm" ? 4 : 25),
    cfg: Number.isFinite(Number(cfg)) ? Number(cfg) : 1.0,
    seed: useSeed
  });

  return {
    file,
    abs,
    url: `/api/gen/file/${encodeURIComponent(file)}`,
    width,
    height,
    /** 片长（秒）：请求值，tela 就近取档 */
    duration: Math.round((result.frames / 24) * 10) / 10,
    frames: result.frames,
    /** 这次渲染花的时间（秒） */
    seconds: Math.round((Date.now() - started) / 100) / 10,
    bytes: result.bytes,
    seed: useSeed
  };
}

/** 取回自己出的图。 */
export function resolve(file) {
  const name = String(file || "").replace(/[\\/]+/g, "");
  if (!name || name !== path.basename(name)) throw new Error("文件名不对");
  const abs = path.join(OUT_DIR, name);
  if (!abs.startsWith(OUT_DIR)) throw new Error("文件名不对");
  return abs;
}
