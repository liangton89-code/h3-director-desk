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

/** 常用的三种取景组合 */
export const VIEW_PRESETS = {
  four: ["face_front", "body_front", "body_left", "body_back"],
  five: ["face_front", "face_left", "body_front", "body_left", "body_back"],
  six: ["face_front", "face_3q_left", "face_back", "body_front", "body_left", "body_back"],
};

const ANCHOR =
  "Preserve the character from <Picture 1> as the prototype: keep the same face, age, facial bone structure, skin tone and texture, hairstyle, hair color, body type and the exact clothing, materials and color palette. " +
  "Do not redesign, beautify, youthify, slimming, restyle, mirror or turn the person. <Picture 1> is the identity anchor, not a stray sketch.";

const SHEET_RULES =
  "One character-sheet sheet: every panel shows the same person, same costume, same lighting and the same plain light-gray studio background. " +
  "No text, no watermark, no captions, no extra people, no duplicate limbs, no background scenery.";

/**
 * 拼 state_json。
 * @param {{ views?: "four"|"five"|"six"|string[], name?: string, desc?: string, style?: string, resolution?: string }} options
 */
export function buildSheetState(options = {}) {
  const preset = typeof options.views === "string" ? options.views : "four";
  const views = Array.isArray(options.views) ? options.views : VIEW_PRESETS[preset] || VIEW_PRESETS.four;
  const name = String(options.name || "the character").trim();
  const desc = String(options.desc || "").replace(/\s+/g, " ").trim();

  // 人物介绍里「音色：…」「性格：…」是给配音/表演用的，画图用不上，去掉免得干扰
  const visualDesc = desc
    .replace(/音色\s*[：:][^。]*。?/g, "")
    .replace(/性格\s*[：:][^。]*。?/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[。，,；;、\s]+$/, "");

  const identity = visualDesc
    ? `Picture 1 is ${name}: ${visualDesc}`
    : `Picture 1 is ${name}; keep the exact appearance shown in Picture 1.`;

  const viewPrompts = {};
  for (const view of views) {
    const frame = VIEW_TEXT[view] || "";
    // 人物介绍里可能自带「拍法/光线」这类单图取景说明，画设定图时以这里的取景为准
    const override = "If the description above carries any single-shot camera or lighting notes, ignore them; the framing below wins.";
    viewPrompts[view] = `${ANCHOR} ${identity}. ${override} ${frame} ${SHEET_RULES}`.replace(/\s+/g, " ").trim();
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
