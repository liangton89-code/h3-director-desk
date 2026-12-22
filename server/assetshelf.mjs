// 资产库「定妆 · 人设卡」那一页的后端：智能分析 / 补全信息 / 无图出一张定妆图 / 复制资产。
// 分析读的是 01–04 存下来的选题、大纲、分集剧本；出图走 tela 的 H3 Image（和出片同一套权重）。
import fsp from "node:fs/promises";
import crypto from "node:crypto";
import * as store from "./store.mjs";
import { STYLE_PRESETS } from "./styles.mjs";
import * as assets from "./assets.mjs";
import * as gen from "./gen.mjs";
import * as tela from "./tela.mjs";
import * as skillpack from "./skillpack.mjs";
import { storyOf, sceneText } from "./storyline.mjs";

const TYPE_NAME = { character: "角色", scene: "场景", prop: "道具" };

/**
 * 出图性别硬锚定：素材上选了「男 / 女」就以它为准，压过描述里可能残留的另一种性别的字样。
 * 只对 character 生效，场景/道具不加。
 */
function sexAnchor(asset, type) {
  if (type !== "character") return "";
  const sex = String(asset?.sex || "").trim();
  if (sex === "male") {
    return "【主体性别·硬约束】画面里只有一位成年男性：男性面部骨骼、方下颌、平胸、有喉结、男性体型与男性服装，绝不要出现女性胸部、女性曲线、女性长发或女性妆容；若下面的描述与该约束冲突，一律以本约束为准。";
  }
  if (sex === "female") {
    return "【主体性别·硬约束】画面里只有一位成年女性：女性面部骨骼、女性体型与女性服装，绝不要出现男性面部特征、胡须或喉结；若下面的描述与该约束冲突，一律以本约束为准。";
  }
  return "";
}

/** 旁白 / 画外音：只出声不出图，不参与出图和补提示词 */
const isNarrator = (a) =>
  (a?.tags || []).includes("旁白") || (/旁白|画外音/.test(String(a?.name || "")) && !String(a?.prompt || "").trim());

/** 把 01–04 的内容拼成一段语料：选题 + 大纲 + 每集剧本（太长就截断，别把接口撑爆） */
export function corpusOf(project, limit = 9000) {
  const story = storyOf(project);
  const parts = [];
  const topic = story.topic || {};
  if (topic.title) parts.push(`【选题】${topic.title}｜${topic.genres?.join?.("、") || ""}｜${topic.tone || ""}｜${topic.style || ""}`);
  if (story.outline) parts.push(`【大纲】${JSON.stringify(story.outline).slice(0, 2000)}`);
  // 直接从剧本导入时（尚无大纲/分集剧本），用原文做素材分析
  if (story.source?.text) parts.push(`【剧本原文】\n${String(story.source.text).slice(0, 4000)}`);
  const episodes = Object.keys(story.episodes).sort((a, b) => Number(a) - Number(b));
  for (const no of episodes) {
    const ep = story.episodes[no];
    const body = ep?.scenes?.length ? sceneText(ep.scenes) : String(ep?.script || "");
    if (body) parts.push(`【第${no}集 ${ep?.title || ""}】\n${body}`);
  }
  // 已有分镜的项目：章节标题 + 分镜词节选，替没有剧本的项目补人物/场景线索
  const chapters = project.chapters || [];
  const shots = chapters.flatMap((c) => c.shots || []);
  if (chapters.length) parts.push(`【已有章节】${chapters.map((c) => c.title).filter(Boolean).join(" / ")}`);
  const sample = shots
    .map((s) => String(s.prompt || ""))
    .filter(Boolean)
    .slice(0, 24)
    .join("\n---\n");
  if (sample) parts.push(`【已有分镜词节选】\n${sample.slice(0, 4000)}`);
  return parts.join("\n\n").slice(0, limit);
}


/** 两个资产名是不是同一东西（多字 / 少字 / 带地名前缀） */
function sameName(a, b) {
  const x = String(a || "").replace(/\s+/g, "");
  const y = String(b || "").replace(/\s+/g, "");
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  let i = 0;
  for (const ch of long) if (i < short.length && ch === short[i]) i += 1;
  return i === short.length && short.length / long.length >= 0.6;
}

/** 剧本里的旁白 / 串场人声线说明（没写就用默认） */
function narratorVoice(corpus) {
  const line = (corpus.match(/(?:串场人|旁白)[^\n。]*/g) || [])
    .map((s) => s.split(/[；;]/).pop().replace(/^[\s：:，,、]+/, "").trim())
    .find((s) => s && s.length <= 30);
  return line || "沉稳、语速平缓";
}

/** 智能分析的上下文：技能规则 + 剧本摘要 + 已有资产（由 AI 副驾按规则产出 JSON，再调 applyAnalyze 落盘） */
export async function analyzeContext({ project }) {
  const corpus = corpusOf(project);
  if (!corpus.trim()) throw store.httpError(400, "还没有剧本或分镜词可以先分析");

  const existing = (project.assets || []).map((a) => `${TYPE_NAME[a.type] || a.type}｜${a.name}｜描述${a.desc ? "有" : "空"}`);
  const input = [
    `【项目】${project.title || ""}${project.intro ? `：${project.intro}` : ""}`,
    `【已有资产】\n${existing.length ? existing.join("\n") : "（一个都没有）"}`,
    `【剧本】\n${corpus}`,
    "【输出】只输出 JSON。已有资产如果信息够用就不要再给；要补的可以给，但 desc 要贴合已有描述，不要换人。"
  ].join("\n\n");
  const system = await skillpack.body("asset-analyze");
  return { system, input };
}

/** 智能分析结果落盘：读剧本建/补人设卡。已存在的按名字合并，只填空字段，不覆盖手写的。 */
export async function applyAnalyze({ project, data }) {
  return store.updateProject(project.id, (fresh) => applyAnalyzeInner(fresh, data));
}
async function applyAnalyzeInner(project, data) {
  const corpus = corpusOf(project);
  const created = [];
  const updated = [];

  const upsert = (type, item) => {
    const name = String(item?.name || "").trim();
    if (!name) return;
    let asset = (project.assets || []).find(
      (a) => a.type === type && sameName(String(a.name || "").trim(), name)
    );
    const desc = String(item?.desc || "").trim();
    const prompt = String(item?.prompt || "").trim();
    const narrator = type === "character" && (name === "旁白" || String(item?.role || "").trim() === "旁白");
    if (!asset) {
      asset = assets.makeAsset({ type, name, desc });
      asset.prompt = narrator ? "" : prompt;
      asset.tags = narrator ? ["旁白"] : item?.role ? [String(item.role).trim()] : [];
      if (type === "character" && item?.voice) asset.voice = { desc: String(item.voice).trim() };
      project.assets.push(asset);
      created.push(asset);
      return;
    }
    let touched = false;
    if (!String(asset.desc || "").trim() && desc) {
      asset.desc = desc;
      touched = true;
    }
    if (!narrator && !String(asset.prompt || "").trim() && prompt) {
      asset.prompt = prompt;
      touched = true;
    }
    if (type === "character" && item?.voice && !String(asset.voice?.desc || "").trim()) {
      asset.voice = { ...(asset.voice || {}), desc: String(item.voice).trim() };
      touched = true;
    }
    if (touched) updated.push(asset);
  };

  for (const item of Array.isArray(data?.characters) ? data.characters : []) upsert("character", item);
  for (const item of Array.isArray(data?.scenes) ? data.scenes : []) upsert("scene", item);
  for (const item of Array.isArray(data?.props) ? data.props : []) upsert("prop", item);

  // 旁白只出声不出图：模型没认出来时按剧本兜底建一条
  if (
    /旁白|画外音|串场人/.test(corpus) &&
    !(project.assets || []).some((a) => a.name === "旁白" || (a.tags || []).includes("旁白"))
  ) {
    upsert("character", {
      name: "旁白",
      role: "旁白",
      desc: "不露脸的旁白声线：只出声音，不出画面。",
      prompt: "",
      voice: narratorVoice(corpus)
    });
  }

  return { created, updated, assets: project.assets };
}


/** 补全信息的上下文：只给「描述空」或「提示词空」的资产补，已经有的不动 */
export async function fillContext({ project }) {
  const targets = (project.assets || []).filter(
    (a) => !isNarrator(a) && (!String(a.desc || "").trim() || !String(a.prompt || "").trim())
  );
  if (!targets.length) return null;

  const corpus = corpusOf(project, 3000);
  const input = [
    `【项目】${project.title || ""}${project.intro ? `：${project.intro}` : ""}`,
    `【剧本摘要】\n${corpus || "（还没有剧本，按项目名和已有信息合理补）"}`,
    `【要补的资产】\n${JSON.stringify(
      targets.map((a) => ({ name: a.name, type: TYPE_NAME[a.type] || a.type, desc: a.desc || "", prompt: a.prompt || "" }))
    )}`,
    "【输出】只输出 JSON。"
  ].join("\n\n");
  const system = await skillpack.body("asset-fill");
  return { system, input, count: targets.length };
}

/** 补全信息结果落盘：只填空白字段，已有内容不动 */
export async function applyFill({ project, data }) {
  return store.updateProject(project.id, (fresh) => applyFillInner(fresh, data));
}
async function applyFillInner(project, data) {
  const targets = (project.assets || []).filter(
    (a) => !isNarrator(a) && (!String(a.desc || "").trim() || !String(a.prompt || "").trim())
  );
  const byName = new Map((project.assets || []).map((a) => [String(a.name || "").trim(), a]));
  const items = Array.isArray(data?.items) ? data.items : Array.isArray(data) ? data : [];
  const updated = [];
  for (const item of items) {
    const asset = byName.get(String(item?.name || "").trim());
    if (!asset || !targets.includes(asset)) continue;
    let touched = false;
    const desc = String(item?.desc || "").trim();
    const prompt = String(item?.prompt || "").trim();
    if (!String(asset.desc || "").trim() && desc) {
      asset.desc = desc;
      touched = true;
    }
    if (!String(asset.prompt || "").trim() && prompt) {
      asset.prompt = prompt;
      touched = true;
    }
    if (asset.type === "character" && item?.voice && !String(asset.voice?.desc || "").trim()) {
      asset.voice = { ...(asset.voice || {}), desc: String(item.voice).trim() };
      touched = true;
    }
    if (touched) updated.push(asset);
  }
  return { updated, skipped: (project.assets || []).length - targets.length, assets: project.assets };
}

/** 没有定妆图的资产：按「类型 + 描述 + 提示词」出一张，存成变体并设为封面 */
export async function makeCard({ project, asset, style }) {
  if (asset.locked) throw store.httpError(409, "这条资产锁着，先解锁再出图");
  if (isNarrator(asset)) throw store.httpError(400, "旁白只出声不出图，不用生成定妆图");
  const desc = String(asset.desc || "").trim();
  const prompt = String(asset.prompt || "").trim();
  if (!desc && !prompt) throw store.httpError(400, "这条资产既没有描述也没有提示词，先点「补全信息」");
  const styleText = String(style ?? project.story?.topic?.style ?? "").trim();
  const chosenStyle = styleText || "写实电影";
  const fixStyle = (s) => {
    let out = String(s || "");
    for (const w of STYLE_PRESETS) {
      if (w === chosenStyle) continue;
      out = out.split(w).join(chosenStyle);
    }
    return out;
  };

  const type = asset.type || "character";
  const frame =
    type === "scene"
      ? "空镜，画面里不要出现人物。景别与机位以提示词为准。"
      : type === "prop"
        ? "单品特写，主体居中，纯色或浅景深背景，不要出现人物。"
        : "人物定妆照：全身正面站姿，双臂自然下垂，纯色背景，面部清晰、服装完整，不要出现第二个主体。";
  const text = [
    `画面风格固定为${chosenStyle}，不要使用其他画风。`,
    sexAnchor(asset, type),
    fixStyle(desc),
    fixStyle(prompt),
    frame,
    `画面里不要出现任何文字、水印、分格边线或拼图排版。画面风格：${chosenStyle}。细节清晰。`
  ]
    .filter(Boolean)
    .join("\n");

  const aspect = type === "scene" ? "16:9" : type === "prop" ? "1:1" : "2:3";
  await tela.ensureServe(); // tela 的图服务没起时先起（和出片共用同一个 daemon）
  const made = await gen.image({ prompt: text, aspect });
  const buffer = await fsp.readFile(made.abs);

  const variant = {
    id: store.newId("var"),
    label: `${TYPE_NAME[type] || type}定妆`,
    note: "",
    source: "gen",
    workflowKey: "tela-h3-image",
    prompt: text,
    createdAt: new Date().toISOString()
  };
  const saved = await assets.saveVariantFile(project.id, asset.id, variant.id, buffer, `${variant.id}.png`);
  variant.file = saved.fileName;
  variant.url = saved.url;
  const latest = await store.updateProject(project.id, (fresh) => {
    const target = (fresh.assets || []).find((a) => a.id === asset.id);
    if (!target) throw store.httpError(404, "资产不存在");
    target.variants.push(variant);
    if (!target.cover) target.cover = variant.id;
    return target;
  });
  await fsp.rm(made.abs, { force: true }).catch(() => {});
  return { asset: latest, variant, seconds: made.seconds };
}

/** 复制一条资产（连变体文件一起拷一份），名字加「 副本」 */
export async function duplicate({ project, assetId }) {
  const src = (project.assets || []).find((a) => a.id === assetId);
  if (!src) throw store.httpError(404, "资产不存在");
  const copy = {
    ...src,
    id: store.newId("ast"),
    name: `${src.name} 副本`.slice(0, 20),
    cover: "",
    variants: [],
    canvas: null,
    createdAt: new Date().toISOString()
  };
  copy.locked = false;
  project.assets.push(copy);
  for (const variant of src.variants || []) {
    const id = store.newId("var");
    const next = { ...variant, id, createdAt: new Date().toISOString() };
    if (variant.file) {
      const abs = store.assetPath(project.id, src.id, variant.file);
      const buffer = await fsp.readFile(abs).catch(() => null);
      if (buffer) {
        const saved = await assets.saveVariantFile(project.id, copy.id, id, buffer, variant.file);
        next.file = saved.fileName;
        next.url = saved.url;
        if (variant.id === src.cover) copy.cover = id;
      }
    }
    copy.variants.push(next);
  }
  if (!copy.cover && copy.variants[0]) copy.cover = copy.variants[0].id;
  await store.updateProject(project.id, (fresh) => {
    if (fresh.assets.some((a) => a.id === copy.id)) return;
    fresh.assets.push(copy);
  });
  return copy;
}

/** 生成全部图要用的「待出图清单」：没图、且没锁 */
export function pending({ project }) {
  return (project.assets || []).filter((a) => !isNarrator(a) && !(a.variants || []).some((v) => v.url) && !a.locked);
}

export const HASH = (buffer) => crypto.createHash("sha1").update(buffer).digest("hex");
