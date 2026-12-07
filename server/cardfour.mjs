/**
 * 角色卡（一张图多格）：四视图（正脸 / 后脑 / 去头身体正背）或三视图（正/背去头身体 + 脸特写）。
 * 两种版式跑的是两条不同的工作流，靠 workflowKey 选：
 * - four：Qwen-Image 2.1 图生图（charcard-fourref，TextEncodeQwenImage21），原照片作为 <Picture 1>；
 * - three：MiniMax H3 Image（charcard-three-minimax，MiniMaxH3ImageConditioning），
 *   和 tela 展示页那张工作室角色卡同一套模型（H3 Image + qwen3vl 32B 文本编码器 + H3 image VAE）。
 * 版式都写在提示词里，不用插件自带的格版式。
 */
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import * as comfy from "./comfy.mjs";
import * as store from "./store.mjs";
import * as workflows from "./workflows.mjs";

export const WORKFLOW_KEY = "charcard-fourref";
export const WORKFLOW_KEYS = {
  three: "charcard-three-minimax",
  four: "charcard-fourref"
};
const OUT_DIR = path.join(store.DATA_DIR, "out");
const DONE = new Set(["success", "error"]);

function findNode(api, classType) {
  const hit = Object.entries(api).find(([, node]) => node?.class_type === classType);
  return hit ? { id: hit[0], node: hit[1] } : null;
}

/**
 * 跑一张四视图。
 * @param {{ photo: { buffer: Buffer, name?: string }, card: { prompt: string, negative?: string, width?: number, height?: number }, seed?: number, steps?: number, workflowKey?: string }} options
 * @returns {Promise<{ file: string, abs: string, url: string, width: number, height: number, prompt: string, seconds: number }>}
 */
export async function run({ photo, card, seed, steps, workflowKey } = {}) {
  if (!photo?.buffer) throw store.httpError(400, "这个角色还没有图，先传一张原照片");
  if (!card?.prompt) throw store.httpError(400, "缺角色卡提示词");

  const wf = await workflows.loadWorkflow(workflowKey || WORKFLOW_KEY);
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

  // MiniMax H3 Image 这条链没有独立的负向输入（负向被 ConditioningZeroOut 置零了），
  // 所以把要避免的东西并进正文末尾，否则等于没有负向。
  const mm = findNode(api, "MiniMaxH3ImageConditioning");
  if (mm) {
    mm.node.inputs.prompt = card.negative
      ? `${card.prompt}\n必须避免：${card.negative}`
      : card.prompt;
    mm.node.inputs.width = width;
    mm.node.inputs.height = height;
  }

  const sampler = findNode(api, "KSampler");
  if (sampler) {
    sampler.node.inputs.seed = Number.isFinite(seed) ? Math.abs(Math.floor(seed)) & 0x7fffffff : Math.floor(Math.random() * 1e9);
    if (Number(steps)) sampler.node.inputs.steps = Number(steps);
  }

  const started = Date.now();
  const promptId = await comfy.submitPrompt(api);
  let entry = null;
  let misses = 0;
  for (;;) {
    if (Date.now() - started > 20 * 60 * 1000) throw new Error("角色卡生成超过 20 分钟还没结束");
    // 大尺寸（比如三视图 2688×1792）采样时 ComfyUI 的 HTTP 会长时间不应答，
    // 8 秒的默认超时会把「正在跑」误判成失败，所以这里给 60 秒并允许这次查询失败。
    const history = await comfy.history(promptId, 60000).catch(() => null);
    entry = history?.[promptId];
    if (entry && DONE.has(String(entry.status?.status_str || ""))) break;
    // 连续查不到 + 引擎本身也失联 = 九成是显存爆了把引擎带崩了，别干等 20 分钟。
    misses = history ? 0 : misses + 1;
    if (misses >= 4) {
      const alive = await comfy.status().catch(() => null);
      if (!alive) throw new Error("生成过程中 ComfyUI 引擎崩了（多半是尺寸太大爆显存），换小一档尺寸再试");
      misses = 0;
    }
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
