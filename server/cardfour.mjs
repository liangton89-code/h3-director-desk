/**
 * 角色卡（一张图多格）：三视图（正/背去头身体 + 脸特写）或四视图（正脸 / 后脑 / 去头身体正背）。
 * 两种版式都走 tela 的 /v1/images/generations（H3 Image，2D image VAE）：
 * - three：3072×2048，实测 27.6 s；
 * - four：2048×2048 方版 2×2，实测 31.9 s。
 * 版式都写在提示词里，不用插件自带的格版式。
 */
import fs from "node:fs/promises";
import path from "node:path";

import * as store from "./store.mjs";
import * as tela from "./tela.mjs";

/** 记账用的工作流键：tela 没有独立工作流，统一记成这个 */
export const TELA_WORKFLOW_KEY = "tela-h3-image";
const OUT_DIR = path.join(store.DATA_DIR, "out");

/**
 * 跑一张角色卡：一张参考图 + 一条多格提示词，一次 /v1/images/generations 就出整张。
 * tela 没有独立的负向词字段，负向并进正文末尾（和 gen.mjs 同一种写法）。
 * @param {{ photo: { buffer: Buffer, name?: string }, card: { prompt: string, negative?: string, width?: number, height?: number }, seed?: number, steps?: number }} options
 */
export async function runTela({ photo, card, seed, steps } = {}) {
  if (!photo?.buffer) throw store.httpError(400, "这个角色还没有图，先传一张原照片");
  if (!card?.prompt) throw store.httpError(400, "缺角色卡提示词");

  const width = Number(card.width) || 3072;
  const height = Number(card.height) || 2048;
  const prompt = card.negative ? `${card.prompt}\n必须避免：${card.negative}` : card.prompt;
  const useSeed = Number.isFinite(seed)
    ? Math.abs(Math.floor(seed)) & 0x7fffffff
    : Math.floor(Math.random() * 1e9);

  const ref = await tela.stageInput(photo.buffer, photo.name || "photo.png");
  await fs.mkdir(OUT_DIR, { recursive: true });
  const file = `ccf_${store.newId("v")}.png`;
  const abs = path.join(OUT_DIR, file);

  // 冷启动（拉 daemon + 载入 19.4 GB 权重，实测 87 s）和渲染本身要分开计时，
  // 否则 seen 的「出图耗时」里混着一次冷启动，看者会以为 tela 出图慢了三倍
  const bootStarted = Date.now();
  await tela.ensureServe();
  const bootSec = Math.round((Date.now() - bootStarted) / 100) / 10;

  const started = Date.now();
  await tela.image({
    prompt,
    width,
    height,
    seed: useSeed,
    steps: Number(steps) || 0,
    refs: [ref],
    out: abs
  });

  return {
    file,
    abs,
    url: `/api/gen/file/${encodeURIComponent(file)}`,
    width,
    height,
    prompt,
    source: "tela",
    seconds: Math.round((Date.now() - started) / 100) / 10,
    bootSec
  };
}
