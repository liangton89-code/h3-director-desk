// 从一张照片出四视图（脸部特写 / 正面 / 侧面 / 背面）。
// 逻辑与提示词搬自 FreeVideo 的 cast_generate.js photoPlan：
//   脸部特写只用原照片 → 正面用「原照片 + 脸部特写」→ 侧面/背面用「原照片 + 脸部特写 + 正面」。
// 出图走 tela 的 H3 Image（/v1/images/generations，refs 按顺序对应 <Picture 1..N>）。
import fs from "node:fs/promises";
import path from "node:path";
import * as tela from "./tela.mjs";
import { newId } from "./store.mjs";
import { OUT_DIR } from "./gen.mjs";

// steps=0 交给 tela 用默认步数（H3 Image 是蒸馏权重，手写 25 步反而慢且发糊）
const STEPS = 0;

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

/**
 * 出一张视图。
 * files: { photo, face?, front? } —— 都是 { buffer, name }
 * 返回 { view, file, url, width, height, seconds }；file 落在 data/out，前端用 /api/gen/file/:file 取。
 */
export async function run({ view, files, seed, steps = STEPS }) {
  const job = plan(view);
  const refs = [];
  for (const role of job.refs) {
    const item = files?.[role];
    if (!item?.buffer) throw new Error(`出「${VIEW_TITLES[view]}」还缺参考图：${role}`);
    refs.push(await tela.stageInput(item.buffer, `${role}.png`));
  }
  const [width, height] = SIZES[view];
  await fs.mkdir(OUT_DIR, { recursive: true });
  const file = `pv_${newId("v")}.png`;
  const abs = path.join(OUT_DIR, file);

  const started = Date.now();
  await tela.image({
    prompt: job.prompt,
    width,
    height,
    seed: Number.isFinite(seed) ? Math.abs(Math.floor(seed)) & 0x7fffffff : Math.floor(Math.random() * 1e9),
    steps: Number(steps) || 0,
    refs,
    out: abs
  });
  return {
    view,
    file,
    abs,
    url: `/api/gen/file/${encodeURIComponent(file)}`,
    width,
    height,
    prompt: job.prompt,
    source: "tela",
    seconds: Math.round((Date.now() - started) / 100) / 10
  };
}
