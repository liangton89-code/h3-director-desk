// 工作流导入与参数映射：任何 ComfyUI「导出(API)」的 json 都能被识别出提示词/宽高/时长/步数/首帧/输出前缀。
import fsp from "node:fs/promises";
import path from "node:path";
import { BUILTIN_WF_DIR, IMPORTED_WF_DIR, httpError, readJson, safeName, writeJson } from "./store.mjs";

const fields = ["prompt", "width", "height", "length", "steps", "image", "prefix"];
const probe = {
  prompt: /prompt|text/i,
  width: /^width$/i,
  height: /^height$/i,
  length: /^(length|num_frames|frames)$/i,
  steps: /^steps$/i,
  image: /^image$/i,
  prefix: /^filename_prefix$/i
};

/** 把「导出(API)」格式规范成 { nodeId: { class_type, inputs } } */
export function normalizeApiWorkflow(raw) {
  if (raw && raw.prompt && typeof raw.prompt === "object") return raw.prompt;
  if (raw && raw.nodes && Array.isArray(raw.nodes)) {
    throw httpError(400, "这是界面版工作流（含 nodes 数组）。请在 ComfyUI 里用「导出 (API)」再导入。");
  }
  if (!raw || typeof raw !== "object") throw httpError(400, "不是合法的 API 工作流 JSON");
  const keys = Object.keys(raw);
  if (!keys.length) throw httpError(400, "工作流是空的");
  const ok = keys.every((k) => raw[k] && typeof raw[k] === "object" && raw[k].class_type);
  if (!ok) throw httpError(400, "缺少 class_type，不像 API 格式工作流");
  return raw;
}

// 节点类型优先级：优先取真正吃 prompt 的视频/文本节点，避免命中提示词拼接的中间节点。
function promptScore(node) {
  const cls = String(node.class_type || "");
  let score = 0;
  if (/ImageToVideo|H3|WanImage|I2V/i.test(cls)) score += 60;
  if (/CLIPTextEncode|TextEncode/i.test(cls)) score += 30;
  if (/Prompt/i.test(cls)) score += 8;
  const p = node.inputs?.prompt;
  const t = node.inputs?.text;
  if (typeof p === "string") score += 25;
  if (typeof t === "string") score += 18;
  return score;
}

function deepFind(nodes, key, want) {
  // 先浅层（node.inputs[key]），再往下钻 2 层，兼容序列/分段节点把参数包在子对象里的情况
  const shallow = nodes.find(({ node }) => want(node.inputs?.[key]));
  if (shallow) return { node: shallow.id, field: key };
  for (const { id, node } of nodes) {
    for (const [k, v] of Object.entries(node.inputs || {})) {
      if (!v || typeof v !== "object" || Array.isArray(v)) continue;
      for (const [k2, v2] of Object.entries(v)) {
        if (!want(v2)) continue;
        if (k2 === key || new RegExp(`(^|_)${key}$`, "i").test(k2)) return { node: id, field: `${k}.${k2}` };
      }
    }
  }
  return null;
}

export function detectMap(api) {
  const map = {};
  const nodes = Object.entries(api).map(([id, node]) => ({ id, node, cls: String(node.class_type || "") }));

  const promptCandidates = nodes
    .filter(({ node }) => typeof node.inputs?.prompt === "string" || typeof node.inputs?.text === "string")
    .sort((a, b) => promptScore(b.node) - promptScore(a.node));
  if (promptCandidates[0]) {
    const { id, node } = promptCandidates[0];
    map.prompt = { node: id, field: typeof node.inputs?.prompt === "string" ? "prompt" : "text" };
  }

  for (const id of ["width", "height", "length"]) {
    const hit = deepFind(nodes, id, (v) => typeof v === "number" && v > 0);
    if (hit) map[id] = hit;
  }

  const stepsHit =
    deepFind(nodes, "steps", (v) => typeof v === "number" && v > 0 && v <= 200) ||
    deepFind(nodes, "sampling_steps", (v) => typeof v === "number" && v > 0 && v <= 200);
  if (stepsHit) map.steps = stepsHit;

  const imageHit = nodes.find(
    ({ cls, node }) => /^LoadImage$/i.test(cls) && typeof node.inputs?.image === "string"
  );
  if (imageHit) map.image = { node: imageHit.id, field: "image" };

  const prefixHit = nodes.find(
    ({ cls, node }) => /Save(Video|Image|AnimatedWEBP|Audio)/i.test(cls) && node.inputs?.filename_prefix
  );
  if (prefixHit) map.prefix = { node: prefixHit.id, field: "filename_prefix" };

  return map;
}

/** 给「参数绑定」面板用的候选字段清单：节点 id + 可直接写的浅层字段。 */
export function listCandidates(api) {
  const out = [];
  for (const [id, node] of Object.entries(api)) {
    for (const [field, value] of Object.entries(node.inputs || {})) {
      if (value && typeof value === "object") continue;
      out.push({ path: `${id}.${field}`, node: id, field, cls: String(node.class_type || ""), value });
    }
  }
  return out;
}


const BUILTIN_NAMES = {
  "pi-h3-dwd-4step": "pi-H3 四步预览",
  "pi-h3-dwd-2step": "pi-H3 两步极速",
  "h3-sixview-16step": "H3 六视图角色造型",
  "aicg3d-dmad-4step": "AICG3D 无限分段（DMAD 四步）",
  "aicg3d-zhengpian-25step": "AICG3D 正片档（int8 25 步）",
  "spark-tts": "SparkTTS 试音",
  "charcard-qwen-ref": "角色卡（带原图 · Qwen 四格双帧 去头身体）",
  "h3-ref2va-hyperflow": "H3 参考生视频（HyperFlow 6 步，吃参考图）",
  "h3-sequence-api": "AICG3D 无限分段（序列 Pika 加速版）",
  "relayvsr-upscale": "视频超分修复（RelayVSR 2×）",
  "charcard-qwen-api": "角色卡（Qwen-Image 2.1 四格双帧·去头身体）"
};

export async function listWorkflows() {
  const out = new Map();
  for (const [dir, source] of [
    [BUILTIN_WF_DIR, "builtin"],
    [IMPORTED_WF_DIR, "imported"]
  ]) {
    const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json") || entry.name.endsWith(".meta.json")) continue;
      const file = path.join(dir, entry.name);
      const key = entry.name.replace(/\.json$/, "");
      const meta = (await readJson(file.replace(/\.json$/, ".meta.json"))) || {};

      // 内置工作流没有 meta：就地解析一次拿节点数与参数映射（4 个文件，代价可忽略）
      let map = meta.map;
      let nodeCount = meta.nodeCount;
      let card = meta.card;
      if (!map || !nodeCount || card === undefined) {
        const raw = await readJson(file);
        if (raw) {
          try {
            const api = normalizeApiWorkflow(raw);
            map = map || detectMap(api);
            nodeCount = nodeCount || Object.keys(api).length;
            // 角色卡类工作流靠 card_state 吃参数，造型室要按这种模式填
            if (card === undefined) {
              card = Object.values(api).some(
                (n) =>
                  n?.inputs &&
                  (n.inputs.card_state !== undefined || n.inputs.character_prompt !== undefined)
              );
            }
          } catch {
            /* 坏文件在列表里显示为 0 节点，点开时再报错 */
          }
        }
      }

      out.set(key, {
        key,
        name: meta.name || BUILTIN_NAMES[key] || key,
        source,
        builtin: source === "builtin",
        file: entry.name,
        map: map || {},
        note: meta.note || "",
        nodeCount: nodeCount || 0,
        card: Boolean(card)
      });
    }
  }
  return [...out.values()].sort((a, b) => a.key.localeCompare(b.key));
}

export async function loadWorkflow(key) {
  if (!/^[\w.\-\u4e00-\u9fa5]+$/.test(String(key || ""))) throw httpError(400, "非法工作流 key");
  const override = (await readJson(path.join(IMPORTED_WF_DIR, `${key}.meta.json`))) || {};
  for (const dir of [IMPORTED_WF_DIR, BUILTIN_WF_DIR]) {
    const file = path.join(dir, `${key}.json`);
    const api = await readJson(file);
    if (!api) continue;
    const own = (await readJson(path.join(dir, `${key}.meta.json`))) || {};
    const meta = { ...own, ...override };
    const normalized = normalizeApiWorkflow(api);
    return { key, api: normalized, map: meta.map || detectMap(normalized), meta };
  }
  throw httpError(404, `工作流 ${key} 不存在`);
}

export async function importWorkflow(rawJson, fileName) {
  const api = normalizeApiWorkflow(rawJson);
  const base = safeName(String(fileName || "workflow").replace(/\.json$/i, ""), "workflow");
  const key = `${base}_${Date.now().toString(36).slice(-4)}`;
  await writeJson(path.join(IMPORTED_WF_DIR, `${key}.json`), api);
  const map = detectMap(api);
  await writeJson(path.join(IMPORTED_WF_DIR, `${key}.meta.json`), {
    name: base,
    map,
    nodeCount: Object.keys(api).length,
    note: ""
  });
  return { key, name: base, map, nodeCount: Object.keys(api).length };
}

export async function saveWorkflowMeta(key, meta) {
  // meta 一律写进 data/workflows：内置工作流也能改参数绑定，且不弄脏仓库
  const file = path.join(IMPORTED_WF_DIR, `${key}.meta.json`);
  const current = (await readJson(file)) || {};
  await writeJson(file, { ...current, ...meta });
  return { ...current, ...meta };
}

function writeField(inputs, field, value) {
  const parts = String(field).split(".");
  let target = inputs;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i];
    if (!target[key] || typeof target[key] !== "object") target[key] = {};
    target = target[key];
  }
  target[parts[parts.length - 1]] = value;
}

/** 按映射把参数写进工作流副本；同时保留上游已有的其它字段。 */
export function applyParams(api, map, params) {
  const clone = JSON.parse(JSON.stringify(api));
  const applied = [];
  for (const field of fields) {
    const slot = map?.[field];
    const value = params?.[field];
    if (!slot || value === undefined || value === null || value === "") continue;
    const node = clone[slot.node];
    if (!node) continue;
    node.inputs = node.inputs || {};
    writeField(node.inputs, slot.field, value);
    applied.push(field);
  }
  for (const [nodeId, patch] of Object.entries(params?.extra || {})) {
    if (!clone[nodeId]) continue;
    clone[nodeId].inputs = { ...(clone[nodeId].inputs || {}), ...patch };
    applied.push(`extra:${nodeId}`);
  }
  return { api: clone, applied };
}

/**
 * 找参考图槽：ref2va 这类节点用 `ref_images.ref_image_0/1/2` 接收多张图，
 * 每个槽接一个 LoadImage 节点。返回按槽号排好序的节点 id 列表。
 */
export function refImageNodes(api) {
  const slots = [];
  for (const [nodeId, node] of Object.entries(api || {})) {
    for (const [key, value] of Object.entries(node?.inputs || {})) {
      const hit = /^ref_images\.ref_image_(\d+)$/.exec(key);
      if (hit && Array.isArray(value)) slots.push({ index: Number(hit[1]), node: value[0] });
    }
  }
  return slots.sort((a, b) => a.index - b.index).map((slot) => slot.node);
}

/** 只保留前 keep 个参考图槽，剩下的从工作流里删掉（否则模板里自带的旧图会被一起送进去）。 */
export function keepRefSlots(api, keep) {
  let removed = 0;
  for (const node of Object.values(api || {})) {
    const inputs = node?.inputs;
    if (!inputs) continue;
    for (const key of Object.keys(inputs)) {
      const hit = /^ref_images\.ref_image_(\d+)$/.exec(key);
      if (hit && Number(hit[1]) >= keep) {
        delete inputs[key];
        removed += 1;
      }
    }
  }
  return removed;
}

/**
 * 带种子的输入：RandomNoise.noise_seed，或各种 seed 字段。
 * 返回 [{ node, field }]，调用方自己决定填什么值。
 */
export function seedInputs(api) {
  const hits = [];
  for (const [nodeId, node] of Object.entries(api || {})) {
    for (const [field, value] of Object.entries(node?.inputs || {})) {
      if (!/^(noise_seed|seed)$/i.test(field)) continue;
      if (typeof value !== "number") continue;
      hits.push({ node: nodeId, field });
    }
  }
  return hits;
}

export function describeWorkflow(key, meta, map) {
  return { key, name: meta?.name || key, map, note: meta?.note || "" };
}
