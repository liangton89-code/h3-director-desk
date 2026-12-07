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
 * 四视图角色卡：一张图四格 —— 正脸 / 后脑 / 去头身体正面 / 去头身体背面。
 * 不走插件自带版式（它的网格是按六格排的，关掉两格后版式文字仍然写「六格、三列」，
 * 模型会画成六格、下排被挤成只有腿），而是直接用 2×2 文字版式 + 原图当 <Picture 1>。
 */
export function buildFourViewCard(options = {}) {
  const name = String(options.name || "角色").trim();
  const looks = splitLooks(options.desc);
  const who = [looks.appearance, looks.outfit].filter(Boolean).join("；");

  const prompt = [
    `把 <Picture 1> 里的这个人物做成一张 2×2 四格角色设定卡（横版 3:2）：`,
    "四格必须等大、严格两行两列、格与格之间用 1 像素浅灰细线分隔；整张图纯浅灰背景（#d9d9d9），画面里不要文字、不要编号、不要标题、不要水印、不要辅助线。",
    "左上格：正面头肩特写，取景从头顶到肩线，头顶留 3% 空隙，肩线以下不出画面；人物正视镜头、双眼平视、表情自然不笑。",
    "右上格：严格 180° 背面头肩特写，只能看到后脑与发型轮廓、后颈与衣领，看不到脸、眼睛、鼻子和嘴。",
    "左下格：正面去头身体，从颈根到鞋底完整入镜不裁切，八头身比例（颈根到鞋底约七个头长）；颈部以上是干净浅灰空白，不出现头部、面部、头发、下巴；双臂自然下垂，站姿正面。",
    "右下格：严格 180° 背面去头身体，同样从颈根到鞋底完整入镜，只看到后脑以下的肩背、后腰、腿和鞋；不出现头部、面部、头发。",
    "四格是同一个人、同一套服装、同一光线（柔和棚拍柔光，平视机位），比例、肤色、体型、发型长度、服装版型与配饰位置必须完全一致；下排两格不画头是为了定身体比例，不是缺漏。",
    `人物：${name}。${who ? `外貌与服装严格照 <Picture 1>：${who.slice(0, 500)}` : "外貌、发型、服装、鞋子全部照 <Picture 1> 保持不变。"} 不要换人、不要美化、不要改衣服颜色和版型。`
  ]
    .filter(Boolean)
    .join("\n");

  const negative = [
    "多手多脚，多余的格子，五格，六格，九宫格，三列",
    "上排出现全身，下排出现头部",
    "文字，水印，编号，标尺，辅助线，边框装饰",
    "换人，换衣服，换发型，美颜滤镜，塑料感，动漫风",
    "重影，拼接痕迹，画格大小不一致"
  ].join("；");

  return {
    name,
    prompt,
    negative,
    width: Number(options.width) || 1920,
    height: Number(options.height) || 1280
  };
}

/**
 * 三视图角色卡：一张横排三联 —— 正面去头身体 / 180° 背面去头身体 / 正面脸部特写。
 * 版式照 tela 展示页那张工作室角色卡，跑的是 MiniMax H3 Image（和 tela 同一套模型），
 * 不是 Qwen-Image：同样是 16GB 5060 Ti，H3 在 4608×3072 上仍然 3 分钟左右出完，Qwen 到 3072×2048 就崩引擎。
 * 实测（H3，6 步）：2304×1536 约 95 秒、3072×2048 约 110 秒、3840×2560 约 145 秒、4608×3072 约 190 秒，
 * 画质到 4608×3072 都没有重影/拼接痕迹，所以默认就拉满 4608×3072。
 */
export const THREE_VIEW_SIZE = { width: 4608, height: 3072 };
export const THREE_VIEW_SIZES = [
  { width: 4608, height: 3072, label: "4608×3072（默认，14MP）" },
  { width: 3840, height: 2560, label: "3840×2560（10MP）" },
  { width: 3072, height: 2048, label: "3072×2048（6MP）" },
  { width: 2304, height: 1536, label: "2304×1536（最省）" }
];

export function buildThreeViewCard(options = {}) {
  const name = String(options.name || "角色").trim();
  const looks = splitLooks(options.desc);
  // 左右两格是「无头身体」，所以这里只喂服装与体型；脸和头发的描述必须拿掉，
  // 不然模型会照着「发髻 / 素木簪」把脑袋又画回来（实测过）。
  const body = [looks.outfit, looks.appearance]
    .filter(Boolean)
    .join("；")
    .split(/[；;。\n]/)
    .filter((line) => line && !/发|髻|簪|眉|眼|唇|胡|脸|面|额|鼻|须/.test(line))
    .join("；")
    .slice(0, 420);

  const prompt = [
    "参考 <Picture 1> 的这个人物，出一张横向三联的角色三视图（横版 3:2，一行三格、三格等宽并排）：",
    "三格必须等大、严格一行三列、格与格之间用 1 像素浅灰细线分隔；整张图纯浅灰背景（#d9d9d9），画面里不要文字、不要编号、不要标题、不要水印、不要辅助线。",
    "左格：正面无头身体。格子的上沿就是衣领，画面上方不留脖子、不留下巴、不留一点点皮肤——头部、脸、头发、脖子全部不出现（就像服装店里没有脑袋的人台模特，肩膀以上是空的），从衣领一直画到鞋底，鞋底留 2% 空隙；双臂自然下垂、正面站姿，八头身比例。",
    "中格：严格 180° 背面无头身体。同一站姿从背后拍，格子下沿到鞋底、上沿就是衣领，肩膀以上是空的，只有肩背、后腰、双腿和鞋，同样不留后颈。",
    "右格：正面脸部特写，取景从头顶到锁骨；这一格的脸必须占满画幅（脸宽约为本格宽度的八成、头顶距格子上沿约 3%、下巴距下沿约 10%），左右不要留大片空白，正视镜头、双眼平视、表情自然不笑；真实的人类皮肤质感，头发、眉毛、配饰都清晰可辨。",
    "整张图里唯一的头长在右侧那一格里。左边和中间两格绝对不能出现头、脸、眼睛、鼻子、嘴或头发——它们是无头身体，领口上方就是背景。",
    "三格是同一套服装、同一光线（柔和棚拍柔光，平视机位）：肤色、体型、服装版型与配饰位置必须完全一致；不是三个人。",
    `人物：${name}。${body ? `服装与体型严格照 <Picture 1>：${body}` : "服装、鞋子、体型比例全部照 <Picture 1> 保持不变。"} 不要换人、不要美化、不要改衣服颜色和版型。`,
    "再强调一次：左格和中格是两截没有脑袋的身体，领口以上留空；只有最右一格有脸。"
  ]
    .filter(Boolean)
    .join("\n");

  const negative = [
    "两行，四格，六格，九宫格，多余的格子，画格大小不一致",
    "左右两格出现头、脸、眼睛、鼻子、嘴、头颈、脖子以上多长出来的东西",
    "身体格裁掉肩或脚，脸特写裁掉头顶",
    "文字，水印，编号，标尺，辅助线，边框装饰",
    "同一格出现两个人，人物重复",
    "换人，换衣服，换发型，美颜滤镜，塑料感，动漫风",
    "重影，拼接痕迹"
  ].join("；");

  return {
    name,
    prompt,
    negative,
    width: Number(options.width) || THREE_VIEW_SIZE.width,
    height: Number(options.height) || THREE_VIEW_SIZE.height
  };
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
