// 自己出图：直接把原生工作流提交给 ComfyUI（/prompt + /history + /view），不经过任何别的软件的接口。
// 只依赖 D:\ComfyUI\models 里的权重与本机 8188。
import fs from "node:fs/promises";
import path from "node:path";
import * as comfy from "./comfy.mjs";
import { BUILTIN_WF_DIR, DATA_DIR, newId } from "./store.mjs";

export const OUT_DIR = path.join(DATA_DIR, "out");
const TEMPLATE = "h3desk-t2i-qwen.json";
const SIZES = {
  "1:1": [1024, 1024],
  "16:9": [1344, 768],
  "9:16": [768, 1344],
  "4:3": [1152, 864],
  "3:4": [864, 1152],
  "3:2": [1216, 832],
  "2:3": [832, 1216]
};

async function template() {
  const text = await fs.readFile(path.join(BUILTIN_WF_DIR, TEMPLATE), "utf8");
  return JSON.parse(text);
}

function params(api, { prompt, negative, width, height, seed, steps }) {
  const next = JSON.parse(JSON.stringify(api));
  for (const node of Object.values(next)) {
    const inputs = node?.inputs || {};
    if ("prompt" in inputs && typeof inputs.prompt === "string") inputs.prompt = prompt;
    if ("negative_prompt" in inputs && typeof inputs.negative_prompt === "string") {
      inputs.negative_prompt = negative;
    }
    if (node.class_type === "EmptyLatentImage") {
      inputs.width = width;
      inputs.height = height;
    }
    if (node.class_type === "KSampler") {
      inputs.seed = seed;
      if (steps) inputs.steps = steps;
    }
    if (node.class_type === "SaveImage") inputs.filename_prefix = "h3desk";
  }
  return next;
}

const DONE = new Set(["success", "error"]);

/** 出一张图，等到落盘，返回 {file, abs, url, width, height, seconds}。 */
export async function image({ prompt, aspect = "16:9", negative = "", seed, steps } = {}) {
  const text = String(prompt || "").trim();
  if (!text) throw new Error("提示词是空的");
  const [width, height] = SIZES[aspect] || SIZES["16:9"];
  const api = params(await template(), {
    prompt: text,
    negative: String(negative || "文字，水印，模糊，低画质，变形"),
    width,
    height,
    seed: Number.isFinite(seed) ? seed & 0xffffffff : Math.floor(Math.random() * 1e9),
    steps: Number(steps) || 0
  });

  const started = Date.now();
  const promptId = await comfy.submitPrompt(api);
  let entry = null;
  for (;;) {
    if (Date.now() - started > 10 * 60 * 1000) throw new Error("出图超过 10 分钟还没结束");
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
  const id = newId("img");
  const file = `${id}.png`;
  const abs = path.join(OUT_DIR, file);
  await comfy.downloadOutput(entry.outputs, abs);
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
