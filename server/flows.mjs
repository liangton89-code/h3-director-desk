// 工作流：工作台自己的 ComfyUI 工作流栏目。
// 只做三件事——列出 workflows/*.json（API 格式）、按参数表改值后提交、把产物收进 data/out。
// 不依赖任何别的软件的接口。
import fs from "node:fs/promises";
import path from "node:path";
import * as comfy from "./comfy.mjs";
import { BUILTIN_WF_DIR, DATA_DIR, httpError, newId } from "./store.mjs";

const OUT_DIR = path.join(DATA_DIR, "out");
const DONE = new Set(["success", "error"]);
const TIMEOUT = 30 * 60 * 1000;
const MAX_BYTES = 512 * 1024 * 1024;

/** 每个类类型能改哪些输入，中文标签 + 控件类型。 */
const SCHEMA = {
  CLIPTextEncode: [
    ["text", "提示词", "text"],
    ["prompt", "提示词", "text"],
    ["negative_prompt", "反向提示词", "text"]
  ],
  TextEncodeQwenImage21: [
    ["prompt", "提示词", "text"],
    ["negative_prompt", "反向提示词", "text"],
    ["resolution", "文本编码分辨率", "number"]
  ],
  TextEncodeQwenImage: [
    ["prompt", "提示词", "text"],
    ["negative_prompt", "反向提示词", "text"]
  ],
  EmptyLatentImage: [
    ["width", "宽", "number"],
    ["height", "高", "number"],
    ["batch_size", "张数", "number"]
  ],
  EmptySD3LatentImage: [
    ["width", "宽", "number"],
    ["height", "高", "number"],
    ["batch_size", "张数", "number"]
  ],
  EmptyHunyuanLatentVideo: [
    ["width", "宽", "number"],
    ["height", "高", "number"],
    ["length", "帧数", "number"],
    ["batch_size", "条数", "number"]
  ],
  KSampler: [
    ["seed", "种子", "seed"],
    ["steps", "步数", "number"],
    ["cfg", "CFG", "number"],
    ["sampler_name", "采样器", "string"],
    ["scheduler", "调度器", "string"],
    ["denoise", "降噪", "number"]
  ],
  KSamplerAdvanced: [
    ["noise_seed", "种子", "seed"],
    ["steps", "步数", "number"],
    ["cfg", "CFG", "number"],
    ["sampler_name", "采样器", "string"],
    ["scheduler", "调度器", "string"]
  ],
  UNETLoader: [["unet_name", "主模型", "string"]],
  UnetLoaderGGUF: [["unet_name", "主模型", "string"]],
  CLIPLoader: [
    ["clip_name", "文本编码器", "string"],
    ["type", "编码器类型", "string"]
  ],
  VAELoader: [["vae_name", "VAE", "string"]],
  LoraLoader: [
    ["lora_name", "LoRA", "string"],
    ["strength_model", "LoRA 强度", "number"]
  ],
  LoraLoaderModelOnly: [
    ["lora_name", "LoRA", "string"],
    ["strength_model", "LoRA 强度", "number"]
  ],
  SaveImage: [["filename_prefix", "文件名前缀", "string"]],
  SaveVideo: [["filename_prefix", "文件名前缀", "string"]]
};

function walk(node, out, nodeId) {
  const inputs = node?.inputs || {};
  const fields = SCHEMA[node?.class_type];
  for (const [key, label, kind] of fields || []) {
    if (!(key in inputs)) continue;
    const value = inputs[key];
    // 被连线覆盖的输入（数组 [节点, 序号]）不能直接改
    if (Array.isArray(value)) continue;
    if (kind === "number" || kind === "seed") {
      if (typeof value !== "number" && typeof value !== "string") continue;
    } else if (typeof value !== "string") {
      continue;
    }
    out.push({ path: `${nodeId}.${key}`, node: nodeId, key, label, kind, value, class: node.class_type });
  }
  // 自定义节点（AICG3D_* / SparkTTSRun 之类）没有登记表，就按名字挑出像参数的字段，别让工作流变成不可改的
  if (!fields) {
    for (const [key, value] of Object.entries(inputs)) {
      if (!/prompt|text|negative|width|height|seed|steps|cfg|name|duration|voice|caption|speech|speed|tier|aspect/i.test(key)) continue;
      if (typeof value !== "string" && typeof value !== "number") continue;
      out.push({
        path: `${nodeId}.${key}`,
        node: nodeId,
        key,
        label: key,
        kind: typeof value === "number" ? "number" : "text",
        value,
        class: node.class_type
      });
    }
  }
}

function describe(file, api) {
  const params = [];
  for (const [nodeId, node] of Object.entries(api)) walk(node, params, nodeId);
  const outputs = [];
  for (const node of Object.values(api)) {
    if (/^Save/i.test(node?.class_type || "")) {
      outputs.push(node.class_type);
      break;
    }
  }
  return {
    file,
    name: file.replace(/\.json$/i, ""),
    nodes: Object.keys(api).length,
    params,
    outputs
  };
}

async function readApi(file) {
  const name = path.basename(String(file || ""));
  if (!name || name !== file || !/\.json$/i.test(name)) throw httpError(400, "工作流文件名不对");
  const abs = path.join(BUILTIN_WF_DIR, name);
  let api;
  try {
    api = JSON.parse(await fs.readFile(abs, "utf8"));
  } catch {
    throw httpError(404, "找不到这个工作流文件");
  }
  // 也接受 ComfyUI /prompt 提交体的形状（{prompt:{...}, client_id}）
  if (api?.prompt && typeof api.prompt === "object" && !api.class_type) api = api.prompt;
  // 只能是 API 格式（节点 id → {class_type, inputs}），界面格式的 links/widgets 用不了
  const first = Object.values(api)[0];
  if (!first || !first.class_type || !first.inputs) throw httpError(400, "这不是 API 格式的工作流（请在 ComfyUI 里用「导出（API）」）");
  return api;
}

function apply(api, values = {}) {
  // 允许三种写法："4.prompt"（精确）、"prompt"（字段名）、"提示词"（中文标签）
  const index = [];
  for (const [nodeId, node] of Object.entries(api)) walk(node, index, nodeId);
  const unused = [];
  for (const [pathKey, raw] of Object.entries(values)) {
    const [nodeId, key] = String(pathKey).split(".");
    const hit =
      api[nodeId] && key && key in (api[nodeId].inputs || {})
        ? { node: api[nodeId], field: key }
        : (() => {
            const found = index.find((p) => p.path === pathKey || p.key === pathKey || p.label === pathKey);
            return found ? { node: api[found.node], field: found.key } : null;
          })();
    if (!hit) {
      unused.push(pathKey);
      continue;
    }
    const current = hit.node.inputs[hit.field];
    if (typeof current === "number" || /^(seed|noise_seed|steps|width|height|length|batch_size|cfg|denoise|resolution)$/.test(hit.field)) {
      const num = Number(raw);
      hit.node.inputs[hit.field] = Number.isFinite(num) ? num : current;
    } else {
      hit.node.inputs[hit.field] = String(raw);
    }
  }
  // 每次跑都用新的文件名前缀，免得覆盖上一次的产物
  const stamp = `${Date.now()}`;
  for (const node of Object.values(api)) {
    if (/^Save/i.test(node?.class_type || "") && typeof node.inputs?.filename_prefix === "string") {
      node.inputs.filename_prefix = `h3desk/wf-${stamp}`;
    }
  }
  return { api, unused };
}

function produced(outputs) {
  const items = [];
  for (const nodeOut of Object.values(outputs || {})) {
    for (const bucket of ["videos", "gifs", "images", "audio"]) {
      for (const item of nodeOut?.[bucket] || []) {
        if ((item.type || "output") === "input") continue;
        items.push({ ...item, bucket });
      }
    }
  }
  return items;
}

const extOf = (name) => (String(name).match(/\.[a-z0-9]+$/i) || [".bin"])[0].toLowerCase();
const kindOf = (name) =>
  /\.(mp4|webm|mov|mkv)$/i.test(name) ? "video" : /\.(mp3|wav|flac|ogg|m4a)$/i.test(name) ? "audio" : "image";

async function fetchView(item) {
  const url = new URL(`${comfy.COMFY_BASE}/view`);
  url.searchParams.set("filename", item.filename);
  if (item.subfolder) url.searchParams.set("subfolder", item.subfolder);
  url.searchParams.set("type", item.type || "output");
  const res = await fetch(url);
  if (!res.ok) throw new Error(`取产物失败：${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_BYTES) throw new Error("产物太大，没有取回来");
  return buf;
}

export async function list() {
  let names = [];
  try {
    names = (await fs.readdir(BUILTIN_WF_DIR)).filter((name) => /\.json$/i.test(name) && !/\.meta\.json$/i.test(name));
  } catch {
    return { ok: true, items: [] };
  }
  const items = [];
  for (const name of names) {
    try {
      items.push(describe(name, await readApi(name)));
    } catch {
      /* 坏文件跳过，不挡列表 */
    }
  }
  items.sort((a, b) => a.name.localeCompare(b.name));
  return { ok: true, items };
}

export async function get(file) {
  const api = await readApi(file);
  return { ok: true, item: describe(path.basename(file), api) };
}

/** 跑一次工作流，等到出结果，把产物收进 data/out。 */
export async function run({ file, values } = {}) {
  const { api, unused } = apply(await readApi(file), values || {});
  const started = Date.now();
  const promptId = await comfy.submitPrompt(api);

  let entry = null;
  for (;;) {
    if (Date.now() - started > TIMEOUT) throw httpError(504, "工作流跑太久（超过 30 分钟），已经放弃等待");
    const history = await comfy.history(promptId);
    entry = history?.[promptId];
    if (entry && DONE.has(String(entry.status?.status_str || ""))) break;
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  if (String(entry.status?.status_str) === "error") {
    const detail = entry.status?.messages?.find((item) => item?.[0] === "execution_error")?.[1];
    throw httpError(500, `工作流报错：${detail?.exception_message || "未知错误"}`);
  }

  const items = produced(entry.outputs);
  if (!items.length) throw httpError(500, "跑完了，但工作流没有产出文件（最后是不是没接保存节点？）");

  await fs.mkdir(OUT_DIR, { recursive: true });
  const files = [];
  for (const item of items) {
    const buf = await fetchView(item);
    const file2 = `${newId("wf")}${extOf(item.filename)}`;
    await fs.writeFile(path.join(OUT_DIR, file2), buf);
    files.push({
      file: file2,
      url: `/api/gen/file/${encodeURIComponent(file2)}`,
      kind: kindOf(item.filename),
      bytes: buf.length
    });
  }
  return {
    ok: true,
    run: { promptId, files, seconds: Math.round((Date.now() - started) / 100) / 10, unused }
  };
}
