/**
 * 通用图生图：一张参考图 + 一句改写要求，出一张新图。
 * 画布上的「位置延伸 / 二次创作」都走这里；出图后由路由存成资产的新变体。
 *
 * 走 tela 的 /v1/images/generations（H3 Image）：参考图作为 <Picture 1> 传进 refs。
 * tela 没有独立负向字段，负向词并进正文末尾（与 cardfour.mjs / gen.mjs 同一种写法）。
 */
import fs from "node:fs/promises";
import path from "node:path";

import * as store from "./store.mjs";
import * as tela from "./tela.mjs";

/** 记账用的工作流键：tela 没有独立工作流，统一记成这个 */
export const WORKFLOW_KEY = "tela-h3-image";
const OUT_DIR = path.join(store.DATA_DIR, "out");

function clampSize(value, fallback) {
  const n = Math.round(Number(value) || fallback);
  const stepped = Math.round(n / 16) * 16;
  return Math.min(1664, Math.max(512, stepped));
}

/**
 * 跑一张图生图。
 * @param {{ image: { buffer: Buffer, name?: string }, prompt: string, negative?: string, width?: number, height?: number, seed?: number, steps?: number }} options
 * @returns {Promise<{ file: string, abs: string, url: string, width: number, height: number, prompt: string, seconds: number, bootSec: number }>}
 */
export async function run({ image, prompt, negative, width, height, seed, steps } = {}) {
  if (!image?.buffer) throw store.httpError(400, "没有参考图");
  const text = String(prompt || "").trim();
  if (!text) throw store.httpError(400, "写一句要把这张图改成什么样");

  const outWidth = clampSize(width, 1024);
  const outHeight = clampSize(height, 1024);
  const merged = String(negative || "").trim() ? `${text}\n必须避免：${String(negative).trim()}` : text;
  const useSeed = Number.isFinite(Number(seed))
    ? Math.abs(Math.floor(Number(seed))) & 0x7fffffff
    : Math.floor(Math.random() * 1e9);

  const ref = await tela.stageInput(image.buffer, image.name || "ref.png");
  await fs.mkdir(OUT_DIR, { recursive: true });
  const file = `i2i_${store.newId("v")}.png`;
  const abs = path.join(OUT_DIR, file);

  await tela.ensureServe();

  const started = Date.now();
  await tela.image({
    prompt: merged,
    width: outWidth,
    height: outHeight,
    seed: useSeed,
    steps: Number(steps) || 0,
    refs: [ref],
    out: abs
  });

  return {
    file,
    abs,
    url: `/api/gen/file/${encodeURIComponent(file)}`,
    width: outWidth,
    height: outHeight,
    prompt: merged,
    seconds: Math.round((Date.now() - started) / 100) / 10
  };
}
