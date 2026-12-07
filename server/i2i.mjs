/**
 * 通用图生图（Qwen-Image 2.1）：一张参考图 + 一句改写要求，出一张新图。
 * 画布上的「位置延伸 / 二次创作」都走这里；出图后由路由存成资产的新变体。
 */
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import * as comfy from "./comfy.mjs";
import * as store from "./store.mjs";
import * as workflows from "./workflows.mjs";

export const WORKFLOW_KEY = "h3desk-i2i-qwen";
const OUT_DIR = path.join(store.DATA_DIR, "out");
const DONE = new Set(["success", "error"]);

function findNode(api, classType) {
  const hit = Object.entries(api).find(([, node]) => node?.class_type === classType);
  return hit ? { id: hit[0], node: hit[1] } : null;
}

function clampSize(value, fallback) {
  const n = Math.round(Number(value) || fallback);
  const stepped = Math.round(n / 16) * 16;
  return Math.min(1664, Math.max(512, stepped));
}

/**
 * 跑一张图生图。
 * @param {{ image: { buffer: Buffer, name?: string }, prompt: string, negative?: string, width?: number, height?: number, seed?: number, steps?: number }} options
 * @returns {Promise<{ file: string, abs: string, url: string, width: number, height: number, prompt: string, seconds: number }>}
 */
export async function run({ image, prompt, negative, width, height, seed, steps } = {}) {
  if (!image?.buffer) throw store.httpError(400, "没有参考图");
  if (!String(prompt || "").trim()) throw store.httpError(400, "写一句要把这张图改成什么样");

  const wf = await workflows.loadWorkflow(WORKFLOW_KEY);
  const api = JSON.parse(JSON.stringify(wf.api));

  const hash = crypto.createHash("sha1").update(image.buffer).digest("hex").slice(0, 12);
  const ext = (String(image.name || "").match(/\.[a-z0-9]+$/i) || [".png"])[0].toLowerCase();
  const imageName = await comfy.uploadImage(image.buffer, `i2i_${hash}${ext}`, "参考图");

  const loadImage = findNode(api, "LoadImage");
  if (loadImage) loadImage.node.inputs.image = imageName;

  const outWidth = clampSize(width, 1024);
  const outHeight = clampSize(height, 1024);
  const latent = findNode(api, "EmptyLatentImage");
  if (latent) {
    latent.node.inputs.width = outWidth;
    latent.node.inputs.height = outHeight;
  }

  const encode = findNode(api, "TextEncodeQwenImage21");
  if (encode) {
    encode.node.inputs.prompt = String(prompt).trim();
    if (negative !== undefined) encode.node.inputs.negative_prompt = String(negative || "");
  }

  const sampler = findNode(api, "KSampler");
  if (sampler) {
    sampler.node.inputs.seed = Number.isFinite(Number(seed)) ? Math.abs(Math.floor(Number(seed))) & 0x7fffffff : Math.floor(Math.random() * 1e9);
    if (Number(steps)) sampler.node.inputs.steps = Number(steps);
  }

  const started = Date.now();
  const promptId = await comfy.submitPrompt(api);
  let entry = null;
  for (;;) {
    if (Date.now() - started > 15 * 60 * 1000) throw new Error("图生图超过 15 分钟还没结束");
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
  const file = `i2i_${store.newId("v")}.png`;
  const abs = path.join(OUT_DIR, file);
  await comfy.downloadOutput(entry.outputs, abs);

  return {
    file,
    abs,
    url: `/api/gen/file/${encodeURIComponent(file)}`,
    width: outWidth,
    height: outHeight,
    prompt: String(prompt).trim(),
    seconds: Math.round((Date.now() - started) / 100) / 10
  };
}
