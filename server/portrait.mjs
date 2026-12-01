/**
 * 角色造型室：按 ComfyUI-H3-Character-Sheet-Designer 的 state_json 协议拼「角色设定图」。
 *
 * 关键点：提示词必须由**这个角色自己的介绍**生成，不能沿用工作流 json 里内置的那套
 * （内置那套写死了别的角色，比如「dark brown leather armour」之类），所以这里整个 state_json 由我们重建。
 */

/** 每张图的取景说明（照抄插件 view_catalog_13 的机位口径，保证和布局图对得上） */
const VIEW_TEXT = {
  face_front: "One front-facing bust, complete head and hair through the upper chest. Both eyes visible; keep it a portrait panel, no legs or feet.",
  face_left: "One strict anatomical left-profile bust, complete head and hair through the upper chest. The nose points to the RIGHT edge of the sheet. One visible eye.",
  face_3q_left: "One anatomical left three-quarter bust at 45 degrees, complete head and hair through the upper chest. The nose points toward the RIGHT edge. Both eyes visible, the farther eye foreshortened.",
  face_3q_right: "One anatomical right three-quarter bust at 45 degrees, complete head and hair through the upper chest. The nose points toward the LEFT edge. Both eyes visible, the farther eye foreshortened.",
  face_back: "One direct rear bust, complete back of head and hair through the upper chest. No face or eyes visible; do not turn the head.",
  body_front: "One full-body front view in a neutral standing pose. Include the complete head through both feet or footwear, with empty space above the head and beneath the soles.",
  body_left: "One strict anatomical left-profile full-body neutral standing view. Nose, chest and toes point to the RIGHT edge of the sheet. Include the complete head through feet or footwear.",
  body_back: "One direct rear full-body neutral standing view. Include the complete head through feet or footwear. No face visible; do not turn the head.",
};

/**
 * 大头四视图的取景：两张只有头部（正面大头照 / 背面），两张只有身体（正面 / 背面，头在画外）。
 * 后两张刻意不用插件内置的 body_* 取景（那套要求「含完整头部到脚」），这里强制从颈部以下裁切。
 */
const HEAD_VIEW_TEXT = {
  face_front:
    "Photorealistic studio headshot of the same person as <Picture 1>: only the head, from the crown to the base of the neck, filling the panel; both eyes visible, sharp focus, natural expression; real human skin texture; plain light-gray background.",
  face_back:
    "Photorealistic studio photo of the back of the same head as <Picture 1>: only the back of the head and hair, crown to the base of the neck; no face, no ear, no shoulders; plain light-gray background.",
  body_front:
    "Photorealistic full-body studio photo cropped at the neck, same person as <Picture 1>: the frame starts below the chin at the collarbone and ends at both feet in shoes; the head is completely outside the frame, no head, no face, no hair; neutral standing pose, arms relaxed at the sides; plain light-gray background.",
  body_back:
    "Photorealistic full-body studio photo seen from behind, cropped at the neck, same person as <Picture 1>: the frame starts at the base of the neck and ends at both feet in shoes; the head is completely outside the frame, no head, no face, no hair; standing straight, arms relaxed; plain light-gray background.",
};

/** 常用的三种取景组合 */
export const VIEW_PRESETS = {
  four: ["face_front", "face_back", "body_front", "body_back"],
  five: ["face_front", "face_left", "body_front", "body_left", "body_back"],
  six: ["face_front", "face_3q_left", "face_back", "body_front", "body_left", "body_back"],
};

const ANCHOR =
  "Identity and appearance come only from <Picture 1>: keep that exact face, facial features and bone structure, age, skin tone and texture, hairstyle, hair color, body type and the exact clothing, materials and color palette shown there. " +
  "Do not follow any written description of the person's face; do not redesign, beautify, youthify, slim, retouch, restyle, mirror or turn them, and never substitute another face.";

const SHEET_RULES =
  "One character-sheet sheet: every panel shows the same person, same costume, same lighting and the same plain light-gray studio background. " +
  "No text, no watermark, no captions, no extra people, no duplicate limbs, no background scenery.";

/**
 * 拼 state_json。
 * @param {{ views?: "four"|"five"|"six"|string[], name?: string, style?: string, resolution?: string }} options
 */
export function buildSheetState(options = {}) {
  const preset = typeof options.views === "string" ? options.views : "four";
  const views = Array.isArray(options.views) ? options.views : VIEW_PRESETS[preset] || VIEW_PRESETS.four;
  const name = String(options.name || "the character").trim();
  // 不再把角色介绍里的人物文字描述塞进提示词：那些文字会让模型照着它重画一张脸，
  // 与参考图对不上就是「人像变化大」的根因。身份一律只认 <Picture 1>。
  const identity = `Picture 1 is ${name}, the person whose sheet this is.`;
  const headless = !Array.isArray(options.views) && preset === "four";
  const texts = headless ? HEAD_VIEW_TEXT : VIEW_TEXT;

  const viewPrompts = {};
  for (const view of views) {
    const frame = texts[view] || "";
    // 大头四视图只放取景词：实测把 ANCHOR / 身份句重复四遍会把模型带偏
    // （多出格子、全身格照样画头），取景词单独用反而听话。
    viewPrompts[view] = headless
      ? frame.trim()
      : `${ANCHOR} ${identity} ${frame} ${SHEET_RULES}`.replace(/\s+/g, " ").trim();
  }

  return JSON.stringify({
    schema_version: 3,
    views,
    size: { mode: "auto", body_height: 1120, manual_width: 2208, manual_height: 1280 },
    part_prompts: {},
    view_prompts: viewPrompts,
    hand_state: "reference",
    clothing_mode: "garment",
    clothing_type: "reference",
    footwear_state: "reference",
    resolution_profile: options.resolution || "high",
  });
}

/** 前端展示用：这次会送进模型的提示词（第一张图的） */
export function previewSheetPrompt(options = {}) {
  const state = JSON.parse(buildSheetState(options));
  const first = state.views[0];
  return { views: state.views, prompt: state.view_prompts[first] || "" };
}

/**
 * 固定的出图种子：同一个角色每次重跑都用同一个，避免「人像每次都不一样」。
 * 不同角色之间种子不同，长得相似的脸也不会撞在一起。
 */
export function stableSeed(assetId) {
  let hash = 2166136261;
  for (const ch of String(assetId || "")) {
    hash ^= ch.codePointAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash) % 2 ** 31;
}

/* ---------------- 角色卡（CharacterCardStudio / Qwen-Image 2.1） ---------------- */

/** 画格提示词里提到具体配饰的，换成本角色时不适用，统一抹掉 */
const SLOT_STRIP = /\s*、?玉簪与衣领/;

/** 把角色的介绍拆成「外貌锁定 / 服装锁定」两段（拆不出来就整段塞外貌） */
function splitLooks(desc) {
  const text = String(desc || "")
    .replace(/音色\s*[：:][^。]*。?/g, "")
    .replace(/性格\s*[：:][^。]*。?/g, "")
    .replace(/【[^】]*】[^【]*/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return { appearance: "", outfit: "" };
  const parts = text.split(/[；;]/).map((s) => s.trim()).filter(Boolean);
  const outfit = parts.filter((s) => /衣|裤|裙|外套|风衣|靴|鞋|帽|手套|围巾|针织|衬衫|制服|道具/.test(s)).join("；");
  const appearance = parts.filter((s) => !outfit.includes(s)).join("；");
  return { appearance: appearance || text, outfit };
}

/**
 * 带原图的角色卡（CardSettingsFive + CharacterCardGeneratorSingle）：
 * 身份只认 <Picture 1>，所以 character_prompt 只写「这是谁 + 长相/穿着照拄原图」，
 * 再把角色自己的介绍当补充（没有就不写）。
 */
export function buildCardSettings(options = {}) {
  const name = String(options.name || "角色").trim();
  const looks = splitLooks(options.desc);
  const extra = [looks.appearance, looks.outfit].filter(Boolean).join("；");
  const character_prompt =
    `同 <Picture 1> 中的这个人：同一张脸、同一发型、同一套服装与配色，不要换人、不要美化。` +
    (extra ? ` 人物设定：${extra}`.slice(0, 600) : "");
  return { title: name, character_prompt };
}

/**
 * 按基础角色卡（工作流里自带的那张）生成本角色要用的 card_state。
 * 只换「这是谁」的部分：标题 / 外貌锁定 / 服装锁定；画格（去头身体那套拍法）沿用模板。
 */
export function buildCardState(baseCard, options = {}) {
  const card = JSON.parse(JSON.stringify(baseCard || {}));
  const looks = splitLooks(options.desc);
  card.version = card.version || 2;
  card.templateId = card.templateId || "dualfour_ref";
  card.title = String(options.name || card.title || "角色");
  card.identity = "";
  card.appearance = looks.appearance;
  card.outfit = looks.outfit;
  card.palette = "";
  // 出图尺寸以卡面为准（节点的 width/height 输出会跟着卡走）
  if (Number(options.width)) card.width = Number(options.width);
  if (Number(options.height)) card.height = Number(options.height);
  card.slots = (card.slots || []).map((slot) => ({
    ...slot,
    prompt: String(slot.prompt || "").replace(SLOT_STRIP, "与衣领"),
  }));
  return card;
}
