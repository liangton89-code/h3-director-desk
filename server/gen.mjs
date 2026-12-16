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

/** 出一张图，等到落盘，返回 {file, abs, url, width, height, seconds}。 */
export async function image({ prompt, aspect = "16:9", negative = "", seed, steps } = {}) {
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
  await tela.image({ prompt: merged, width, height, seed: useSeed, steps: Number(steps) || 0, out: abs });

  return {
    file,
    abs,
    url: `/api/gen/file/${encodeURIComponent(file)}`,
    width,
    height,
    seconds: Math.round((Date.now() - started) / 100) / 10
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
