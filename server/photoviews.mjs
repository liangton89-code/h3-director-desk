// 从一张照片出四视图（脸部特写 / 正面 / 侧面 / 背面）。
// 逻辑与提示词搬自 FreeVideo 的 cast_generate.js photoPlan：
//   脸部特写只用原照片 → 正面用「原照片 + 脸部特写」→ 侧面/背面用「原照片 + 脸部特写 + 正面」。
// 出图走本机 ComfyUI 的 Qwen-Image 2.1 图生图（TextEncodeQwenImage21，最多 16 张参考图），
// 不经过任何外部软件的接口。
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import * as comfy from "./comfy.mjs";
import { newId } from "./store.mjs";
import { OUT_DIR } from "./gen.mjs";

const UNET = "qwen\\qwen_image_2.1_int8_convrot.safetensors";
const CLIP = "qwen3vl_8b_int8_convrot.safetensors";
const VAE = "qwen_image_2.1_vae_bf16.safetensors";
const STEPS = 25;
const REF_RESOLUTION = 1024;

/** 屏幕顺序：特写 → 正面 → 侧面 → 背面 */
export const VIEWS = ["face", "front", "side", "back"];
export const VIEW_TITLES = { face: "脸部特写", front: "正面", side: "侧面", back: "背面" };

// 尺寸：特质固定 1024×1280；全身 832×1472（9:16 左右的竖构图）
const SIZES = { face: [1024, 1280], front: [832, 1472], side: [832, 1472], back: [832, 1472] };

const BACKDROP = "on a clean light grey background with soft even light";
const PHOTO_END = "A real photograph of one person, sharp focus.";
const WHO = "<Picture 1> is the original photo of this person and <Picture 2> is a close-up of the same person's face.";
const WHO_AND_FRONT =
  "<Picture 1> is the original photo of this person, <Picture 2> is a close-up of the same person's face and <Picture 3> is the full-body front view of this person.";
const BODY_SAME = "The body shape and appearance are the same as the person in <Picture 1>.";

const PROMPTS = {
  face:
    "Image 1 shows the person. A tight close-up portrait of this person: the face from the forehead to the chin fills about half of the picture height, the eyes lie on the upper third line, the top of the hair reaches the top edge, and the neck and the tops of the shoulders fill the lower part; the person faces the camera at eye level with a neutral expression; the eyes, nose, lips and skin are sharp. The face shape, eyes, nose, mouth, age, hairline, hairstyle, glasses and accessories match image 1. On a plain light grey studio backdrop with soft even light. One photograph of one person.",
  front: `{WHO} Turn this person into a full-body front photograph: standing and facing the camera, the whole body from the top of the head to the feet, the arms relaxed at the sides, ${BACKDROP}. The face shape, eyes, eyebrows, nose, mouth, skin tone, age, hairstyle and hairline are the same as the face in <Picture 2>. {BODY} {CLOTHES} ${PHOTO_END}`,
  side: `{WHO} Turn this person into a full-body side view: the whole body turned 90 degrees to the left, the nose, chest and toes pointing to the left edge of the picture, one eye visible, the near shoulder in front of the far shoulder, the arms relaxed, the whole body from the top of the head to the feet, ${BACKDROP}. The face, seen from the side, has the same shape, eyebrows, nose, lips, skin tone and age as the face in <Picture 2>, and the hairstyle and hairline are the same as in <Picture 2>. {BODY} {CLOTHES} ${PHOTO_END}`,
  back: `{WHO} Turn this person into a full-body view from directly behind: the back of the head, the hair, the shoulders, the back, the back of the clothes and the heels face the camera, the head and the body point the same way, the arms relaxed, the whole body from the top of the head to the feet, ${BACKDROP}. The hair colour, hairstyle and hairline are the same as in <Picture 2>. {BACKBODY} {CLOTHES} ${PHOTO_END}`
};

/**
 * 服装锁定：实测留空时模型会自己改衣服（风衣变西装），所以显式要求照抄 <Picture 1> 的穿着。
 */
const CLOTHES =
  "Wearing exactly the same clothes, shoes and accessories as in <Picture 1>, with the same colours, materials and layering; do not change or restyle the outfit.";

function fill(template, { who = WHO, body = BODY_SAME, backbody = BODY_SAME } = {}) {
  return template
    .replace(/\{WHO\}/g, who)
    .replace(/\{BODY\}/g, body)
    .replace(/\{BACKBODY\}/g, backbody)
    .replace(/\{CLOTHES\}/g, CLOTHES)
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 每个视图的提示词与参考图顺序。
 * refs 里的名字按顺序对应 <Picture 1>、<Picture 2>、<Picture 3>。
 */
export function plan(view) {
  if (!VIEWS.includes(view)) throw new Error(`不认识的视图：${view}`);
  if (view === "face") return { view, refs: ["photo"], prompt: PROMPTS.face };
  if (view === "front") return { view, refs: ["photo", "face"], prompt: fill(PROMPTS.front) };
  return { view, refs: ["photo", "face", "front"], prompt: fill(PROMPTS[view], { who: WHO_AND_FRONT }) };
}

/** 拼 ComfyUI API 图：只挂这一张图用得上的参考图节点。 */
function graph({ refNames, prompt, width, height, seed, steps }) {
  const api = {
    "1": { class_type: "UNETLoader", inputs: { unet_name: UNET, weight_dtype: "default" } },
    "2": { class_type: "CLIPLoader", inputs: { clip_name: CLIP, type: "qwen_image", device: "default" } },
    "3": { class_type: "VAELoader", inputs: { vae_name: VAE } }
  };
  const encode = {
    clip: ["2", 0],
    prompt,
    negative_prompt: "",
    resolution: REF_RESOLUTION,
    vae: ["3", 0]
  };
  refNames.forEach((name, index) => {
    const id = `10${index + 1}`;
    api[id] = { class_type: "LoadImage", inputs: { image: name } };
    encode[`images.image_${index + 1}`] = [id, 0];
  });
  api["20"] = { class_type: "TextEncodeQwenImage21", inputs: encode };
  api["21"] = { class_type: "EmptyLatentImage", inputs: { width, height, batch_size: 1 } };
  api["22"] = {
    class_type: "KSampler",
    inputs: {
      model: ["1", 0],
      seed,
      steps,
      cfg: 1,
      sampler_name: "euler",
      scheduler: "simple",
      positive: ["20", 0],
      negative: ["20", 1],
      latent_image: ["21", 0],
      denoise: 1
    }
  };
  api["23"] = { class_type: "VAEDecode", inputs: { samples: ["22", 0], vae: ["3", 0] } };
  api["24"] = { class_type: "SaveImage", inputs: { images: ["23", 0], filename_prefix: "h3desk/photoview" } };
  return api;
}

const DONE = new Set(["success", "error"]);

async function uploadOne(buffer, name) {
  const hash = crypto.createHash("sha1").update(buffer).digest("hex").slice(0, 12);
  const ext = (String(name || "").match(/\.[a-z0-9]+$/i) || [".png"])[0].toLowerCase();
  return comfy.uploadImage(buffer, `pv_${hash}${ext}`, "参考图");
}

/**
 * 出一张视图。
 * files: { photo, face?, front? } —— 都是 { buffer, name }
 * 返回 { view, file, url, width, height, seconds }；file 落在 data/out，前端用 /api/gen/file/:file 取。
 */
export async function run({ view, files, seed, steps = STEPS }) {
  const job = plan(view);
  const refNames = [];
  for (const role of job.refs) {
    const item = files?.[role];
    if (!item?.buffer) throw new Error(`出「${VIEW_TITLES[view]}」还缺参考图：${role}`);
    refNames.push(await uploadOne(item.buffer, item.name));
  }
  const [width, height] = SIZES[view];
  const api = graph({
    refNames,
    prompt: job.prompt,
    width,
    height,
    seed: Number.isFinite(seed) ? Math.abs(Math.floor(seed)) & 0x7fffffff : Math.floor(Math.random() * 1e9),
    steps: Number(steps) || STEPS
  });

  const started = Date.now();
  const promptId = await comfy.submitPrompt(api);
  let entry = null;
  for (;;) {
    if (Date.now() - started > 10 * 60 * 1000) throw new Error(`出「${VIEW_TITLES[view]}」超过 10 分钟还没结束`);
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
  const file = `pv_${newId("v")}.png`;
  const abs = path.join(OUT_DIR, file);
  await comfy.downloadOutput(entry.outputs, abs);
  return {
    view,
    file,
    abs,
    url: `/api/gen/file/${encodeURIComponent(file)}`,
    width,
    height,
    prompt: job.prompt,
    seconds: Math.round((Date.now() - started) / 100) / 10
  };
}
