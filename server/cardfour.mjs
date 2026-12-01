/**
 * 四视图角色卡（一张图四格）：正脸 / 后脑 / 去头身体正面 / 去头身体背面。
 * 走 Qwen-Image 2.1 图生图（TextEncodeQwenImage21），原照片作为 <Picture 1>，
 * 版式（2×2 四格）写在提示词里，不用插件自带的六格版式。
 */
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import * as comfy from "./comfy.mjs";
import * as store from "./store.mjs";
import * as workflows from "./workflows.mjs";

export const WORKFLOW_KEY = "charcard-fourref";
const OUT_DIR = path.join(store.DATA_DIR, "out");
const DONE = new Set(["success", "error"]);

function findNode(api, classType) {
  const hit = Object.entries(api).find(([, node]) => node?.class_type === classType);
  return hit ? { id: hit[0], node: hit[1] } : null;
}

/**
 * 跑一张四视图。
 * @param {{ photo: { buffer: Buffer, name?: string }, card: { prompt: string, negative?: string, width?: number, height?: number }, seed?: number, steps?: number }} options
 * @returns {Promise<{ file: string, abs: string, url: string, width: number, height: number, prompt: string, seconds: number }>}
 */
export async function run({ photo, card, seed, steps } = {}) {
  if (!photo?.buffer) throw store.httpError(400, "这个角色还没有图，先传一张原照片");
  if (!card?.prompt) throw store.httpError(400, "缺四视图提示词");

  const wf = await workflows.loadWorkflow(WORKFLOW_KEY);
  const api = JSON.parse(JSON.stringify(wf.api));

  const hash = crypto.createHash("sha1").update(photo.buffer).digest("hex").slice(0, 12);
  const ext = (String(photo.name || "").match(/\.[a-z0-9]+$/i) || [".png"])[0].toLowerCase();
  const photoName = await comfy.uploadImage(photo.buffer, `ccf_${hash}${ext}`, "参考图");

  const loadImage = findNode(api, "LoadImage");
  if (loadImage) loadImage.node.inputs.image = photoName;

  const width = Number(card.width) || 1920;
  const height = Number(card.height) || 1280;
  const latent = findNode(api, "EmptyLatentImage");
  if (latent) {
    latent.node.inputs.width = width;
    latent.node.inputs.height = height;
  }

  const encode = findNode(api, "TextEncodeQwenImage21");
  if (encode) {
    encode.node.inputs.prompt = card.prompt;
    if (card.negative !== undefined) encode.node.inputs.negative_prompt = card.negative;
  }

  const sampler = findNode(api, "KSampler");
  if (sampler) {
    sampler.node.inputs.seed = Number.isFinite(seed) ? Math.abs(Math.floor(seed)) & 0x7fffffff : Math.floor(Math.random() * 1e9);
    if (Number(steps)) sampler.node.inputs.steps = Number(steps);
  }

  const started = Date.now();
  const promptId = await comfy.submitPrompt(api);
  let entry = null;
  for (;;) {
    if (Date.now() - started > 15 * 60 * 1000) throw new Error("四视图超过 15 分钟还没结束");
    const history = await comfy.history(promptId);
    entry = history?.[promptId];
    if (entry && DONE.has(String(entry.status?.status_str || ""))) break;
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  if (String(entry.status?.status_str) === "error") {
    const message = entry.status?.messages?.find((item) => item?.[0] === "execution_error")?.[1];
    throw new Error(`ComfyUI 报错：${message?.exception_message || "未知错误"}`);
  }

  await fs.mkdir(OUT_DIR, { recursive: true });
  const file = `ccf_${store.newId("v")}.png`;
  const abs = path.join(OUT_DIR, file);
  await comfy.downloadOutput(entry.outputs, abs);

  return {
    file,
    abs,
    url: `/api/gen/file/${encodeURIComponent(file)}`,
    width,
    height,
    prompt: card.prompt,
    seconds: Math.round((Date.now() - started) / 100) / 10
  };
}
