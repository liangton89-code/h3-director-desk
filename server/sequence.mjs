/**
 * AICG3D「无限长视频」序列工作流（界面版转换成的 API 图）的单镜出片改造。
 *
 * 原图是 6 段串行；这里只留第一段，把它当成「一个镜头一段」来用：
 * 段时长按镜头秒数给（节点 seconds 上限 30 秒），参考图走 H3MediaLoader 的 media_state，
 * 音色走 H3CharacterVoiceLibrary 的 voice_state。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { stripCaptionInWorkflow } from "./caption.mjs";

/** 本机实际装了的权重，覆盖模板里指向缺失文件的那几项 */
export const LOCAL_SLOTS = {
  fl2va_model: "minimax_h3_fl2va_pruned_int8_convrot.safetensors",
  ref2va_model: "MiniMax/minimax_h3_ref2va_pruned_nvfp4.safetensors",
  text_encoder: "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors",
  video_vae: "minimax_h3_video_vae_fp16.safetensors",
  audio_vae: "minimax_h3_audio_vae_fp32.safetensors",
  lora_2: "minimax\\minimax_h3_DMAD_4step_full_lora_avg_rank_39_bf16.safetensors",
  latent_upscale_model: "minimax_h3_latent_upscaler_3d_fp16.safetensors"
};

const SEQUENCE_CLASS = "AICG3D_H3SequenceSegment";

function nodesOfType(api, cls) {
  return Object.keys(api).filter((id) => api[id]?.class_type === cls);
}

/** 把段链裁成一个段，并让末尾的放大节点直接吃这一段 */
function keepOnlyFirstSegment(api, warn) {
  const segs = nodesOfType(api, SEQUENCE_CLASS);
  if (!segs.length) {
    warn.push("模板里没有 AICG3D_H3SequenceSegment，无法按镜头出片");
    return null;
  }
  const first = segs[0];
  for (const id of segs.slice(1)) {
    delete api[id];
    // 顺带清掉只为这些段服务的提示词拆分节点
  }
  for (const id of Object.keys(api)) {
    const n = api[id];
    for (const [key, value] of Object.entries(n.inputs || {})) {
      if (Array.isArray(value) && segs.slice(1).includes(String(value[0]))) {
        // 指向被删段落的输入改指第一段
        n.inputs[key] = [first, value[1]];
      }
    }
  }
  // 提示词拆分节点（如果没人用了）删掉
  for (const id of nodesOfType(api, "AICG3D_H3PromptSegmentSplit")) {
    api[id] = { ...api[id], inputs: { ...api[id].inputs } };
  }
  return first;
}

/**
 * 组装单镜出片用的 API 图。
 * @param {object} template 转换好的 API 图（会被深拷贝）
 * @param {object} opts { prompt, seconds, aspect, resolution, steps, seed, mediaState, voiceState }
 */
export function buildShotWorkflow(template, opts = {}) {
  const warnings = [];
  const api = JSON.parse(JSON.stringify(template));
  const segId = keepOnlyFirstSegment(api, warnings);
  if (!segId) return { api, warnings };

  // 兜底：工作流模板内置的示例提示词（如 AICG3D_H3PromptSegmentSplit 节点）里
  // 带着「画面无字幕」这类否定指令——实测否定式同样会让 H3 把字画到画面底部。
  // 用户提示词在 index.mjs 已清洗，这里把整张图剩下的文本输入再洗一遍。
  const cleared = stripCaptionInWorkflow(api);
  if (cleared) warnings.push(`已清除工作流内置字幕指令 ${cleared} 处`);

  const seg = api[segId];
  seg.inputs.prompt = String(opts.prompt || "");
  seg.inputs.seconds = Math.min(30, Math.max(0.2, Number(opts.seconds) || 5));
  seg.inputs.seed = Number(opts.seed) || 0;

  // 分段重抽时用上一段的末帧当本段第一帧的锚点，画面才接得上
  if (opts.guideImage) {
    api.__guide = { class_type: "LoadImage", inputs: { image: String(opts.guideImage) } };
    seg.inputs.guide_image = ["__guide", 0];
    seg.inputs.guide_frame_idx = 0;
  }

  const globalId = nodesOfType(api, "AICG3D_H3SequenceGlobal")[0];
  if (globalId) {
    const g = api[globalId].inputs;
    if (opts.aspect) g.aspect_ratio = opts.aspect;
    if (opts.resolution) g.resolution = opts.resolution;
    if (opts.steps) g.steps = Math.max(1, Number(opts.steps));
    if (opts.fps) g.fps = Number(opts.fps);
  }

  const loaderId = nodesOfType(api, "AICG3D_H3Loader")[0];
  if (loaderId && opts.localSlots) {
    const inputs = api[loaderId].inputs;
    for (const [slot, value] of Object.entries(LOCAL_SLOTS)) {
      if (slot in inputs) inputs[slot] = value;
    }
  }

  const upscaleId = nodesOfType(api, "AICG3D_H3FinalSequenceUpscale")[0];
  if (upscaleId) {
    const u = api[upscaleId].inputs;
    if (opts.secondPass !== undefined) u.second_pass = Boolean(opts.secondPass);
    if (opts.upscaleMode) u.upscale_mode = opts.upscaleMode;
    if (opts.upscaleScale) u.upscale_scale = Number(opts.upscaleScale);
    if (opts.targetWidth) u.target_width = Number(opts.targetWidth);
    if (opts.targetHeight) u.target_height = Number(opts.targetHeight);
  }

  const mediaId = nodesOfType(api, "AICG3D_H3MediaLoader")[0];
  const media = opts.mediaState || (mediaId ? api[mediaId].inputs.media_state : null);
  if (mediaId && media !== null) {
    api[mediaId].inputs.media_state = typeof media === "string" ? media : JSON.stringify(media);
  }

  const voiceId = nodesOfType(api, "AICG3D_H3CharacterVoiceLibrary")[0];
  if (voiceId && opts.voiceState) {
    api[voiceId].inputs.voice_state = JSON.stringify(opts.voiceState);
    api[voiceId].inputs.enabled = true;
  }

  if (opts.prefix) {
    const saveId = nodesOfType(api, "SaveVideo")[0];
    if (saveId) api[saveId].inputs.filename_prefix = opts.prefix;
  }

  return { api, warnings, segmentId: segId };
}

/** 模板里 ref 参考图槽对应的 LoadImage 节点（没有就是不走参考图） */
export function refImageNodeIds(api) {
  const ids = [];
  for (const [id, node] of Object.entries(api)) {
    if (!/LoadImage$/i.test(node.class_type || "")) continue;
    if (Object.values(node.inputs || {}).some((v) => Array.isArray(v) && v.length === 2 && typeof v[1] === "number")) {
      continue; // 接了别的节点的图，不是模板自带槽位
    }
    ids.push(id);
  }
  return ids;
}

export async function loadSequenceTemplate(file) {
  const raw = await fs.readFile(file, "utf8");
  return JSON.parse(raw);
}

export function defaultTemplatePath(root) {
  return path.join(root, "workflows", "h3-sequence-api.json");
}
