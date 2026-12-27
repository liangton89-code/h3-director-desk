// 「从一句话到可拍剧本」：导演大师 01–04 四步 skill 搬进本工作台。
//   ① skills/chain/story-topic.md    想法 → 选题配置（剧名/题材/受众/调性/画风/结局/集数/创作方向）
//   ② skills/chain/story-outline.md  选题 → 创作大纲（角色名单、时空、三幕、节奏、爽点、分集目录、付费卡点）
//   ③ skills/chain/story-script.md   单集摘要 → 结构化场次剧本（scenes/lines + places/props）
//   ④ skills/chain/story-check.md    剧本核对（12 项检测，只报错与只改错，不另写情节）
// 原文出自「导演大师」(© 2025 AI搅拌手)，只在本机工作台内部使用。
// 产物统一落 project.story，结构：
//   { topic, outline, episodes: { "1": {number,title,scenes,places,props,review} }, updatedAt }
// 本文件只做「拼上下文 + 规范化 + 落盘」；生成由接入的 AI 副驾（MCP agent）按上下文里的技能规则完成。
import fsp from "node:fs/promises";
import path from "node:path";
import * as store from "./store.mjs";
import * as skillpack from "./skillpack.mjs";

// 提示词走技能包仓（server/skills）：默认吃 chain/<slot>.md，可在「技能包」页换绑
const rules = (slot) => skillpack.body(slot);

/**
 * 互动影游每部作品有自己一个「生产项目」，素材库和分镜编辑台都定位到它。
 * 短剧那套流程一旦写进这个项目，作品的素材 / 分镜就被别的片子占了（还会把项目改名），
 * 所以从这里开始就要拦住：导入剧本、保存选题都不许落在作品的生产项目上。
 */
async function ownerGameTitle(projectId) {
  const id = String(projectId || "");
  if (!id) return "";
  const dir = path.join(store.DATA_DIR, "interactive");
  let names = [];
  try {
    names = await fsp.readdir(dir);
  } catch {
    return "";
  }
  for (const name of names) {
    const meta = await fsp
      .readFile(path.join(dir, name, "game.json"), "utf8")
      .then((raw) => JSON.parse(raw))
      .catch(() => null);
    if (meta?.projectId === id) return String(meta.title || "互动影游");
  }
  return "";
}

async function assertStoryWritable(project) {
  const owner = await ownerGameTitle(project?.id);
  if (!owner) return;
  throw store.httpError(
    400,
    `「${project.title || ""}」是互动影游《${owner}》的生产项目，短剧流程不能写在这里：请先「新建项目」，再导入剧本。`
  );
}

function text(value) {
  return String(value ?? "").trim();
}

/**
 * 原文里写死的成片时长。广告/竖屏短片多半在正文里就标了「25 秒」「duration_seconds: 25」，
 * 这种必须优先用，不能再按选题里那个空值掉到默认 90 秒。
 */
export function sourceSeconds(raw) {
  const body = String(raw || "");
  if (!body.trim()) return 0;
  const patterns = [
    /duration_seconds\s*[:=]\s*(\d+(?:\.\d+)?)/i,
    /(?:total_)?duration\s*[:=]\s*(\d+(?:\.\d+)?)/i,
    /(?:时长|片长|总时长|成片时长|成片长度)\s*[:：]?\s*(\d+(?:\.\d+)?)\s*(?:秒|s\b)/i,
    /(\d+(?:\.\d+)?)\s*(?:秒|s)\s*(?:竖屏|横屏|短片|广告|成片|视频|片长)/i,
    /(\d+(?:\.\d+)?)\s*(?:秒|s)\s*[·・/|]\s*\d+\s*镜/i,
    /\d+\s*镜\s*[·・/|]\s*(\d+(?:\.\d+)?)\s*(?:秒|s\b)/i,
    /(\d+(?:\.\d+)?)\s*(?:秒|s\b)\s*(?:的)?(?:竖屏|短片|广告|成片|视频)/i
  ];
  for (const re of patterns) {
    const hit = body.match(re);
    const num = Number(hit?.[1]);
    if (Number.isFinite(num) && num >= 5 && num <= 600) return Math.round(num);
  }
  return 0;
}

/** 每集时长：原文写死的时长 > 选题里那句「3分钟 / 90秒」 > 默认 90 秒 */
export function episodeSeconds(topic, sourceText = "") {
  const fromSource = sourceSeconds(sourceText);
  if (fromSource) return fromSource;
  const raw = text(topic?.episodeDuration);
  const num = Number((raw.match(/\d+(?:\.\d+)?/) || [])[0]);
  if (!Number.isFinite(num) || num <= 0) return 90;
  if (/分钟|min/i.test(raw)) return Math.round(num * 60);
  return Math.round(num);
}

export function storyOf(project) {
  const raw = project?.story || {};
  return {
    topic: raw.topic || null,
    outline: raw.outline || null,
    episodes: raw.episodes || {},
    source: raw.source || null,
    updatedAt: raw.updatedAt || ""
  };
}

function touch(project) {
  project.story = { ...storyOf(project), updatedAt: new Date().toISOString() };
  return project.story;
}

function episodeOf(project, number) {
  const story = storyOf(project);
  return story.episodes[String(number)] || null;
}

/* ---------------- ① 选题 ---------------- */

export async function topicContext({ project, idea, extra }) {
  const system = await rules("story-topic");
  const old = storyOf(project).topic || {};
  const input = [
    idea ? `【用户的方向】\n${text(idea)}` : "【用户的方向】\n（没给方向，按项目名和简介自己定一个能拍的微短剧选题）",
    project.title ? `【项目名】${text(project.title)}` : "",
    project.intro ? `【项目简介】${text(project.intro)}` : "",
    Object.keys(old).length ? `【现有选题】\n${JSON.stringify(old)}` : "",
    extra ? `【额外要求】\n${text(extra)}` : "",
    "【输出】只输出一个 JSON 对象，键只用 title、genres、audience、tone、style、ending、totalEpisodes、language、notes、supplements、episodeDuration。字段规则按 system 里的「选题页字段」执行：audience 必须「性别 · 年龄」，tone 与 style 只能用预设词，supplements 没有就不写。"
  ]
    .filter(Boolean)
    .join("\n\n");
  return { system, input };
}

/* ---------------- ② 大纲 ---------------- */

function normalizeOutline(json, totalEpisodes) {
  const outline = { ...json };
  outline.characters = (Array.isArray(json.characters) ? json.characters : [])
    .map((item) => ({
      name: text(item?.name),
      role: text(item?.role),
      description: text(item?.description)
    }))
    .filter((item) => item.name);
  const total = Math.max(1, Number(totalEpisodes) || 1);
  outline.episodes = (Array.isArray(json.episodes) ? json.episodes : [])
    .map((item, i) => ({
      number: Number(item?.number) || i + 1,
      title: text(item?.title),
      synopsis: text(item?.synopsis),
      logline: text(item?.logline)
    }))
    .sort((a, b) => a.number - b.number)
    .slice(0, Math.max(1, Math.min(200, total)));
  outline.paywalls = (Array.isArray(json.paywalls) ? json.paywalls : []).map((item) => ({
    episode: text(item?.episode),
    type: text(item?.type),
    suspense: text(item?.suspense)
  }));
  return outline;
}

export async function outlineContext({ project, extra }) {
  const story = storyOf(project);
  if (!story.topic) throw new Error("先在①选题里定下选题，再生成大纲");
  const system = await rules("story-outline");
  const total = Math.max(1, Math.min(200, Number(story.topic.totalEpisodes) || 1));
  const input = [
    `【选题】\n${JSON.stringify(story.topic)}`,
    `【本轮】action=generate_outline：一次输出完整大纲，episodes 必须写满选题总集数 ${total} 集，number 从 1 连续到 ${total}。`,
    extra ? `【额外要求】\n${text(extra)}` : "",
    "【输出】只输出一个 JSON 对象，键只用 characters、setting、logline、coreConflict、synopsis、want、need、flaw、worldRules、acts、rhythm、satisfaction、endingDesign、emotionAnchor、episodes、paywalls。"
  ]
    .filter(Boolean)
    .join("\n\n");
  return { system, input, total };
}

export async function saveOutline({ project, outline: input }) {
  if (!input || typeof input !== "object") throw new Error("大纲内容为空");
  const story = storyOf(project);
  if (!story.topic) throw new Error("先在①选题里定下选题，再保存大纲");
  const fallback = Array.isArray(input.episodes) ? input.episodes.length : 1;
  const total = Math.max(1, Math.min(200, Number(story.topic?.totalEpisodes) || fallback || 1));
  const outline = normalizeOutline(input, total);
  project.story = { ...story, outline, updatedAt: new Date().toISOString() };
  await store.saveProject(project);
  return outline;
}

/* ---------------- ③ 分集剧本 ---------------- */

function normalizeScenes(json) {
  const scenes = (Array.isArray(json.scenes) ? json.scenes : []).map((scene, i) => ({
    number: Number(scene?.number) || i + 1,
    heading: text(scene?.heading),
    durationSec: Math.max(1, Math.round(Number(scene?.durationSec) || 0) || 10),
    lines: (Array.isArray(scene?.lines) ? scene.lines : [])
      .map((line) => {
        const type = ["action", "voiceover", "dialogue"].includes(line?.type) ? line.type : "action";
        return {
          type,
          speaker: type === "dialogue" ? text(line?.speaker) : "",
          text: text(line?.text),
          emotion: type === "dialogue" ? text(line?.emotion) : ""
        };
      })
      .filter((line) => line.text)
  }));
  scenes.forEach((scene, i) => (scene.number = i + 1));
  return scenes;
}

/** 场次渲染成 check skill 认识的那种写法（动作/描述：… / 角色（情绪）：台词 / 旁白：…） */
export function sceneText(scenes) {
  return scenes
    .map((scene) => {
      const head = `${scene.number}. ${scene.heading}（${scene.durationSec}秒）`;
      const body = scene.lines.map((line) => {
        if (line.type === "dialogue") return `${line.speaker}${line.emotion ? `（${line.emotion}）` : ""}：${line.text}`;
        if (line.type === "voiceover") return `旁白：${line.text}`;
        return `动作/描述：${line.text}`;
      });
      return [head, ...body].join("\n");
    })
    .join("\n\n");
}

/** 场次转成分镜台能吃的章节正文（对白用「角色名：“台词”」，05 拆分镜表认这个） */
export function sceneToScript(scene) {
  const body = scene.lines.map((line) => {
    if (line.type === "dialogue") return `${line.speaker}：“${line.text}”`;
    if (line.type === "voiceover") return `旁白：${line.text}`;
    return line.text;
  });
  return `（第${scene.number}场 · ${scene.heading} · 约${scene.durationSec}秒）\n${body.join("\n")}`;
}

function priorScripts(project, no) {
  const prior = [];
  for (let i = Math.max(1, no - 2); i < no; i += 1) {
    const ep = episodeOf(project, i);
    if (ep?.scenes?.length) prior.push(`第${i}集 ${ep.title}\n${sceneText(ep.scenes).slice(0, 1500)}`);
  }
  return prior;
}

function knownNames(story) {
  const knownPlaceNames = [...new Set(Object.values(story.episodes).flatMap((ep) => (ep.places || []).map((p) => text(p.name))))];
  const knownPropNames = [...new Set(Object.values(story.episodes).flatMap((ep) => (ep.props || []).map((p) => text(p.name))))];
  return { knownPlaceNames, knownPropNames };
}

export async function episodeContext({ project, number, extra }) {
  const story = storyOf(project);
  if (!story.outline) throw new Error("先在②大纲里生成大纲，再写分集剧本");
  const total = Math.max(1, Math.min(200, Number(story.topic?.totalEpisodes) || 1));
  const no = Math.max(1, Math.min(total, Number(number) || 1));
  const brief = (story.outline.episodes || []).find((item) => item.number === no) || {};
  const seconds = episodeSeconds(story.topic, story.source?.text);
  const prior = priorScripts(project, no);
  const { knownPlaceNames, knownPropNames } = knownNames(story);

  const system = await rules("story-script");
  const input = [
    `【剧名】${text(project.title)}`,
    `【本集】第${no}集 · ${brief.title || ""}\n摘要：${brief.synopsis || ""}\n看点：${brief.logline || ""}`,
    `【画风】${text(story.topic?.style) || "写实电影"}`,
    `【对白语言】dialogueLang=zh`,
    `【本集目标时长】episodeDurationSec=${seconds}`,
    story.outline.characters?.length ? `【角色设计】\n${JSON.stringify(story.outline.characters)}` : "",
    knownPlaceNames.length ? `【已有场景名】${knownPlaceNames.join("、")}` : "",
    knownPropNames.length ? `【已有道具名】${knownPropNames.join("、")}` : "",
    prior.length ? `【priorEpisodeScripts】\n${prior.join("\n\n")}` : "",
    extra ? `【额外要求】\n${text(extra)}` : "",
    "【输出】只输出一个 JSON 对象，键只用 scenes、places、props。一场只做一件事，各场 durationSec 相加要贴近 episodeDurationSec；单场 3–15 秒，不要给一整场写超过 15 秒，也不要为了凑数把场次拉长。"
  ]
    .filter(Boolean)
    .join("\n\n");
  return { system, input, number: no };
}

export async function saveEpisode({ project, number, json }) {
  if (!json || typeof json !== "object") throw new Error("分集剧本内容为空");
  const story = storyOf(project);
  if (!story.outline) throw new Error("先在②大纲里生成大纲，再写分集剧本");
  const total = Math.max(1, Math.min(200, Number(story.topic?.totalEpisodes) || 1));
  const no = Math.max(1, Math.min(total, Number(number) || 1));
  const brief = (story.outline.episodes || []).find((item) => item.number === no) || {};
  const episode = {
    number: no,
    title: brief.title || `第${no}集`,
    scenes: normalizeScenes(json),
    places: (Array.isArray(json.places) ? json.places : []).map((item) => ({
      name: text(item?.name),
      description: text(item?.description),
      lighting: text(item?.lighting),
      landmarks: text(item?.landmarks),
      styleNotes: text(item?.styleNotes)
    })),
    props: (Array.isArray(json.props) ? json.props : []).map((item) => ({
      name: text(item?.name),
      description: text(item?.description),
      material: text(item?.material),
      sizeNote: text(item?.sizeNote),
      styleNotes: text(item?.styleNotes)
    })),
    updatedAt: new Date().toISOString()
  };
  if (!episode.scenes.length) throw new Error("没有给到场次（scenes），按技能规则补出场次后再保存");
  project.story = { ...story, episodes: { ...story.episodes, [String(no)]: episode }, updatedAt: new Date().toISOString() };
  await store.saveProject(project);
  return episode;
}

/**
 * 手动改本集剧本：只覆盖 scenes（场标题、时长、每行台词/动作），
 * 标题、场景卡、道具卡保持原样，并打 editedAt 标记，方便提示重新审核。
 */
export async function updateEpisode({ project, number, scenes }) {
  const story = storyOf(project);
  const no = Math.max(1, Number(number) || 1);
  const current = story.episodes?.[String(no)];
  if (!current) throw new Error(`第${no}集还没有剧本，先写出来再手改`);
  const next = normalizeScenes({ scenes: Array.isArray(scenes) ? scenes : current.scenes });
  if (!next.length) throw new Error("至少留一场，且每场至少留一行有字的描述");
  const stamp = new Date().toISOString();
  const episode = { ...current, scenes: next, updatedAt: stamp, editedAt: stamp };
  project.story = { ...story, episodes: { ...story.episodes, [String(no)]: episode }, updatedAt: stamp };
  await store.saveProject(project);
  return episode;
}

/* ---------------- ④ 审核 ---------------- */

export async function reviewContext({ project, number, sourceText = "", fix = false }) {
  const story = storyOf(project);
  const no = Math.max(1, Number(number) || 1);
  const episode = episodeOf(project, no);
  if (!episode?.scenes?.length) throw new Error(`第${no}集还没有剧本`);
  const fromSource = Boolean(story.source?.text);
  const system = await rules(fromSource ? "story-check-from" : "story-check");
  const names = (story.outline?.characters || []).map((item) => item.name).filter(Boolean);
  let source = text(sourceText);
  if (!source && fromSource) {
    const sec = splitSource(story.source.text).find((s) => s.number === no);
    source = sec?.text || "";
  }
  const input = [
    fix ? "【action】check_script" : "【action】detect_script",
    `【characterNames】${JSON.stringify(names)}`,
    "【speakerAlias】{}",
    `【scenes】\n${sceneText(episode.scenes)}`,
    "【渲染约定】动作行写成「动作/描述：…」，对白写成「角色名（情绪）：台词」，旁白写成「旁白：…」——旁白已经是对的类型，不要再报第 10 项。",
    source
      ? `【sourceText】\n${source}`
      : "【sourceText】本集没有拆分原文（这是按大纲原创的分集剧本）。第 5、6、7 项改为按大纲的分集摘要与角色名单核对：不得出现角色名单之外的新人物、不得把集末才发生的事提前。其余各项照常检查。"
  ].join("\n\n");
  return { system, input, number: no, fix: Boolean(fix) };
}

export async function saveReview({ project, number, json, fix = false }) {
  const data = json && typeof json === "object" ? json : {};
  const no = Math.max(1, Number(number) || 1);
  const story = storyOf(project);
  const episode = episodeOf(project, no);
  if (!episode?.scenes?.length) throw new Error(`第${no}集还没有剧本`);
  if (fix) {
    if (data.consistent === true) return { consistent: true, issues: episode.review?.issues || [] };
    const scenes = normalizeScenes(data);
    if (!scenes.length) throw new Error("修正结果里没有场次（scenes），先看问题清单手工改");
    const next = { ...episode, scenes, updatedAt: new Date().toISOString() };
    project.story = { ...story, episodes: { ...story.episodes, [String(no)]: next }, updatedAt: new Date().toISOString() };
    await store.saveProject(project);
    return { consistent: true, episode: next };
  }

  const review = {
    needsRevision: Boolean(data?.needsRevision),
    summary: text(data?.summary) || (data?.needsRevision ? "有问题要改" : "按检测项看过，没有要修正的地方"),
    issues: (Array.isArray(data?.issues) ? data.issues : []).map((item) => ({
      item: text(item?.item),
      where: text(item?.where),
      problem: text(item?.problem),
      evidence: text(item?.evidence),
      suggestion: text(item?.suggestion)
    })),
    at: new Date().toISOString()
  };
  project.story = {
    ...story,
    episodes: { ...story.episodes, [String(no)]: { ...episode, review } },
    updatedAt: new Date().toISOString()
  };
  await store.saveProject(project);
  return review;
}

/* ---------------- ⑤ 落成章节（给分镜台用） ---------------- */

export async function applyEpisode({ project, number, replace = false }) {
  const no = Math.max(1, Number(number) || 1);
  const episode = episodeOf(project, no);
  if (!episode?.scenes?.length) throw new Error(`第${no}集还没有剧本`);
  const prefix = `第${no}集`;
  if (replace) project.chapters = (project.chapters || []).filter((chapter) => !text(chapter.title).startsWith(prefix));
  const existing = new Set((project.chapters || []).map((chapter) => text(chapter.title)));
  const made = episode.scenes.map((scene) => ({
    id: store.newId("ch"),
    title: `${prefix} 场${scene.number} · ${scene.heading}`,
    script: sceneToScript(scene),
    durationSec: Math.max(1, Math.round(Number(scene.durationSec) || 0)),
    shots: []
  })).filter((chapter) => !existing.has(chapter.title));
  project.chapters = [...(project.chapters || []), ...made];
  await store.saveProject(project);
  return made;
}

/* ---------------- 重选创作方式（清空四步结果，可保留导入的原文） ---------------- */

export async function resetStory({ project, keepSource = true }) {
  const story = storyOf(project);
  const source = keepSource ? story.source : null;
  project.story = {
    topic: null,
    outline: null,
    episodes: {},
    source,
    updatedAt: new Date().toISOString()
  };
  await store.saveProject(project);
  return project.story;
}

/* ---------------- 从剧本创作（导演大师 pack 原生技能） ---------------- */

/** 按「第 N 集 / EP01」行把导入的剧本切成集；找不到就整篇当第 1 集 */
export function splitSource(raw) {
  const text = String(raw || "").replace(/\r\n/g, "\n").trim();
  if (!text) return [];
  const lines = text.split("\n");
  const marks = [];
  lines.forEach((line, i) => {
    if (/^\s*(第\s*[0-9一二三四五六七八九十百千]+\s*集|EP\s*\d+|第\s*[0-9一二三四五六七八九十]+\s*章)/i.test(line)) marks.push(i);
  });
  if (!marks.length) return [{ number: 1, title: "全文", text }];
  return marks.map((start, k) => {
    const end = k + 1 < marks.length ? marks[k + 1] : lines.length;
    return { number: k + 1, title: lines[start].trim(), text: lines.slice(start, end).join("\n").trim() };
  });
}

export function sourceMeta(project) {
  const source = storyOf(project).source;
  if (!source?.text) return null;
  const sections = splitSource(source.text);
  return {
    name: source.name || "导入剧本",
    chars: source.text.length,
    sections: sections.map((s) => ({ number: s.number, title: s.title, chars: s.text.length })),
    updatedAt: source.updatedAt || ""
  };
}

export async function importSource({ project, text: raw, name = "" }) {
  const content = text(raw);
  if (!content) throw new Error("剧本正文不能为空");
  await assertStoryWritable(project);
  const source = { name: text(name) || "导入剧本", text: content, updatedAt: new Date().toISOString() };
  project.story = { ...storyOf(project), source, updatedAt: new Date().toISOString() };
  await store.saveProject(project);
  return sourceMeta(project);
}

export async function saveTopic({ project, topic: input }) {
  if (!input || typeof input !== "object") throw new Error("选题草稿为空");
  await assertStoryWritable(project);
  const old = storyOf(project).topic || {};
  const topic = { ...old, ...input };
  if (topic.title) {
    const nextTitle = text(topic.title);
    const oldTitle = text(old.title);
    if (nextTitle !== oldTitle || !project.title || project.title === oldTitle) project.title = nextTitle;
  }
  if (topic.notes && (!project.intro || project.intro === text(old.notes))) project.intro = text(topic.notes);
  project.story = { ...storyOf(project), topic, updatedAt: new Date().toISOString() };
  await store.saveProject(project);
  return topic;
}

export function basicTopic(project) {
  const src = storyOf(project).source;
  if (!src?.text) return null;
  const sections = splitSource(src.text);
  const firstLine =
    src.text
      .split(/\r?\n/)
      .map((s) => s.replace(/^#+\s*/, "").trim())
      .find(Boolean) || "";
  const base = String(src.name || "").trim();
  const title = (base && base !== "导入剧本" ? base : firstLine).slice(0, 30) || "未命名剧本";
  const count = Math.max(1, sections.length);
  return {
    title,
    genres: [],
    audience: "",
    tone: "",
    style: "",
    ending: "OE",
    totalEpisodes: Math.min(200, count),
    language: /[\u4e00-\u9fff]/.test(src.text) ? "zh-CN" : "en-US",
    notes: `已按原文结构整理为 ${count} 集。AI 副驾未接入或分析失败，题材、受众、调性、画风请在选题页补全后保存。`
  };
}

export async function topicFromScriptContext({ project, extra }) {
  const story = storyOf(project);
  if (!story.source?.text) throw new Error("先导入剧本，再定选题");
  const sections = splitSource(story.source.text);
  const system = await rules("story-topic-script");
  const old = story.topic || {};
  const input = [
    `【sourceText】\n${story.source.text.slice(0, 40000)}`,
    `【storyHeadings】\n${sections.map((s) => s.title).join("\n")}`,
    `【currentTopic】\n${Object.keys(old).length ? JSON.stringify(old) : "（无）"}`,
    `【episodeCountCap】200`,
    extra ? `【extra】\n${text(extra)}` : "",
    "【输出】只输出一个 JSON 对象，键只用 title、genres、audience、tone、style、ending、totalEpisodes、language、notes、supplements、episodeDuration。"
  ]
    .filter(Boolean)
    .join("\n\n");
  return { system, input };
}

/** 从剧本版大纲：返回各段的子技能与输入（分集摘要 → 角色时空 → 故事线三幕 → 爽点结局） */
export async function outlineFromScriptContext({ project, extra }) {
  const story = storyOf(project);
  if (!story.source?.text) throw new Error("先导入剧本");
  if (!story.topic) throw new Error("先在①选题里定下选题，再生成大纲");
  const sections = splitSource(story.source.text);
  const extraLine = extra ? `【extra】\n${text(extra)}` : "";
  const parts = [];
  for (let i = 0; i < sections.length; i += 1) {
    const sec = sections[i];
    const input = [`【第 ${i + 1} 集原文】\n${sec.text.slice(0, 20000)}`, extraLine].filter(Boolean).join("\n\n");
    parts.push({ label: `分集摘要 · 第${i + 1} 集（story-outline-summary）`, system: await rules("story-outline-summary"), input });
  }
  const materialRule = await rules("story-outline-cast");
  const storyRule = await rules("story-outline-story");
  const endingRule = await rules("story-outline-ending");
  return {
    guide: "先对每个分段按所附技能产出分集摘要（number、title、synopsis、logline、names），拼成【分集摘要】；再按下面三个子技能（角色时空 / 故事线三幕 / 爽点结局）生成对应字段，合并后只输出一个大纲 JSON（键：characters、setting、logline、coreConflict、synopsis、want、need、flaw、worldRules、acts、rhythm、satisfaction、endingDesign、emotionAnchor、episodes、paywalls），交给 story_outline_save。",
    parts,
    aggregate: [
      { label: "角色时空（story-outline-cast）", system: materialRule },
      { label: "故事线三幕（story-outline-story）", system: storyRule },
      { label: "爽点结局（story-outline-ending）", system: endingRule }
    ],
    extra: extraLine
  };
}

/** 从剧本版分集剧本：只吃该集原文切片，保真改编（faithful） */
export async function episodeFromScriptContext({ project, number, extra, adapt = "faithful" }) {
  const story = storyOf(project);
  if (!story.source?.text) throw new Error("先导入剧本");
  if (!story.outline) throw new Error("先在②大纲里生成大纲，再写分集剧本");
  const sections = splitSource(story.source.text);
  const total = Math.max(1, Math.min(200, Number(story.topic?.totalEpisodes) || sections.length));
  const no = Math.max(1, Math.min(total, Number(number) || 1));
  const sec = sections.find((s) => s.number === no) || sections[no - 1];
  if (!sec) throw new Error(`导入的剧本里没有第${no}集`);
  const brief = (story.outline.episodes || []).find((item) => item.number === no) || {};
  const seconds = episodeSeconds(story.topic, story.source?.text);
  const prior = priorScripts(project, no);
  const { knownPlaceNames, knownPropNames } = knownNames(story);
  const characters = (story.outline.characters || []).map((c) => ({ name: c.name, aliases: [] }));
  const characterNames = characters.map((c) => c.name).filter(Boolean);
  const mode = ["faithful", "extract", "shell"].includes(adapt) ? adapt : "faithful";
  const input = [
    `【本集拆分原文（sourceText）】\n${sec.text.slice(0, 20000)}`,
    "【sourceScope】episode-slice：本集只用上面这份原文，不得越到别的集",
    `【characters】\n${JSON.stringify(characters)}`,
    `【characterNames】${JSON.stringify(characterNames)}`,
    "【speakerAlias】{}",
    prior.length ? `【priorEpisodeScripts】\n${prior.join("\n\n")}` : "",
    "【dialogueLang】zh",
    `【episodeDurationSec】${seconds}`,
    `【adapt】${mode}`,
    `【act】generate_script`,
    knownPlaceNames.length ? `【已有场景名】${knownPlaceNames.join("、")}` : "",
    knownPropNames.length ? `【已有道具名】${knownPropNames.join("、")}` : "",
    extra ? `【额外要求】\n${text(extra)}` : "",
    "【输出】只输出一个 JSON 对象，键只用 scenes、places、props。scenes 的每场含 number、heading、durationSec、lines（type=action|voiceover|dialogue，dialogue 带 speaker 与 emotion）。"
  ]
    .filter(Boolean)
    .join("\n\n");
  const system = await rules("story-script-from");
  return { system, input, number: no, title: brief.title || `第${no}集` };
}
