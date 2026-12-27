// 「按流程出分镜词」：两步 skill 搬进本工作台。
//   ① skills/chain/storyboard-board.md   本场剧本 → 分镜表（beats 时间轴、mode/景别/运镜、framePrompt）
//   ② skills/chain/storyboard-shot-zh.md 单镜设定 → MiniMax H3 中文视频提示词（r2v 六段 / Base 三字段）
// 两步原文出自「导演大师」(© 2025 AI搅拌手) 的分镜 skill，只在本机工作台内部使用。
// 本文件只做「拼上下文 + 规范化 + 校验 + 落盘」；生成由接入的 AI 副驾（MCP agent）完成。
import * as store from "./store.mjs";
import * as skillpack from "./skillpack.mjs";
import { normalize as normalizeRefs } from "./refplan.mjs";

/** 出片与帧数换算都按 24fps（和 edits.mjs / sequenceParams 一致） */
export const FPS = 24;

const MODES = new Set(["t2v", "i2v", "fl2v", "r2v"]);
const SIZES = new Set(["extreme-wide", "wide", "medium", "medium-close", "close", "extreme-close"]);
const CAMERAS = new Set([
  "Static Shot", "Push In", "Pull Out", "Zoom In", "Zoom Out",
  "Pan Left", "Pan Right", "Truck Left", "Truck Right",
  "Tilt Up", "Tilt Down", "Pedestal Up", "Pedestal Down",
  "Arc Shot", "Tracking Shot", "Shake Slightly", "Shake Strongly", "POV"
]);

// 提示词走技能包仓（server/skills）：默认吃 chain/<slot>.md，可在「技能包」页换绑
const rules = (slot) => skillpack.body(slot);
// 生成由接入的 AI 副驾（MCP agent）完成，这里只做规范化、校验与落盘

/**
 * 从提示词正文/字段里读本镜时长（秒）：优先 detailed_description 里时间戳的最大终点，
 * 其次段头「【…｜6秒】」这类写法；读不到返回 0（不改帧数）。
 */
export function promptDurationSec(prompt, fields) {
  // 手改的 prompt 优先（fields 在只改正文时不会跟着变），prompt 里读不到再看 fields
  const read = (text) => {
    let max = 0;
    for (const m of String(text || "").matchAll(/(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\s*[–\-—~～至]\s*(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?/g)) {
      const end = Number(m[4]) * 60 + Number(m[5]) + (m[6] ? Number(`0.${m[6]}`) : 0);
      if (end > max) max = end;
    }
    if (max > 0) return max;
    const head =
      String(text || "").match(/【[^】\n]*?(\d+(?:\.\d+)?)\s*(?:秒|s)[^】\n]*】/i) ||
      String(text || "").match(/（\s*(\d+(?:\.\d+)?)\s*(?:秒|s)\s*）/i);
    return head ? Number(head[1]) : 0;
  };
  const sec = read(prompt) || read(fields?.detailed_description);
  return Number.isFinite(sec) && sec > 0 ? Math.min(30, Math.max(1, sec)) : 0;
}

/* ---------------- 素材与剧本 ---------------- */

function namesOf(project, type) {
  return (project.assets || [])
    .filter((asset) => asset.type === type)
    .map((asset) => String(asset.name || "").trim())
    .filter(Boolean);
}

/** 这一场的剧本：章节上存的 script 优先，否则把已有镜头的正文拼起来 */
export function scriptOf(chapter) {
  const own = String(chapter.script || "").trim();
  if (own) return own;
  return (chapter.shots || [])
    .map((shot) => String(shot.prompt || "").trim())
    .filter(Boolean)
    .join("\n\n");
}

/** 本镜点名的资产：先看分镜层的名字，再看提示词/节拍/章节标题里有没有提到 */
export function castOf(project, shot, chapter = null) {
  const byName = new Map((project.assets || []).map((asset) => [String(asset.name || "").trim(), asset]));
  const picked = [];
  const push = (name) => {
    const key = String(name || "").trim();
    const asset = key && byName.get(key);
    if (asset && !picked.includes(asset)) picked.push(asset);
  };
  (shot.characterNames || []).forEach(push);
  push(shot.sceneName);
  (shot.propNames || []).forEach(push);
  if (picked.length) return picked;
  // 老镜头没有分镜层字段 / 出词前提示词还是空的：按正文里出现过的资产名兜底
  // （按类型各自匹配；先用场景/道具名把文本遮掉，避免「吴洞庭院」里的“吴洞”被当成出场角色）
  const text = [
    shot.prompt,
    shot.framePrompt,
    shot.dialogue,
    shot.title,
    ...(Array.isArray(shot.beats) ? shot.beats.map((beat) => ` ${String(beat?.text || "").trim()}`) : [])
  ].join("\n");
  const hasImage = (asset) => (asset.variants || []).some((variant) => variant && (variant.file || variant.url));
  const byLong = (list) => [...list].sort((a, b) => String(b.name).length - String(a.name).length);
  const scenes = byLong((project.assets || []).filter((a) => a.type === "scene"));
  const props = byLong((project.assets || []).filter((a) => a.type === "prop"));
  const chars = byLong((project.assets || []).filter((a) => a.type === "character" && String(a.name).trim() !== "旁白"));
  const mask = (src, list) =>
    byLong(list).reduce((out, asset) => {
      const n = String(asset.name || "").trim();
      return n.length >= 2 ? out.split(n).join("　") : out;
    }, src);
  const masked = mask(text, [...scenes, ...props]);
  for (const asset of chars) {
    const name = String(asset.name || "").trim();
    if (name.length >= 2 && hasImage(asset) && masked.includes(name)) picked.push(asset);
  }
  for (const asset of scenes) {
    const name = String(asset.name || "").trim();
    if (name.length >= 2 && hasImage(asset) && text.includes(name)) picked.push(asset);
  }
  for (const asset of props) {
    const name = String(asset.name || "").trim();
    if (name.length >= 2 && hasImage(asset) && text.includes(name)) picked.push(asset);
  }
  return picked;
}

const CATEGORY = { character: "角色", scene: "场景", prop: "道具" };

/* ---------------- ① 拆分镜表 ---------------- */

export function boardInput({ project, chapter, script, targetSec }) {
  const lines = [
    `【本场剧本】（${chapter.title || "未命名场次"}）`,
    script.trim() || "（空）",
    "",
    "【可用资产】",
    `角色：${namesOf(project, "character").join("、") || "（无）"}`,
    `场景：${namesOf(project, "scene").join("、") || "（无）"}`,
    `道具：${namesOf(project, "prop").join("、") || "（无）"}`,
    "",
    `【本场时长】约 ${targetSec} 秒`,
    "",
    "【资产约束】",
    "- characterNames 只列本场剧本/本镜 beats 里真正出场（有动作或台词）的角色资产名；旁白不算出场角色；场景名里的字（如「吴洞屋内」的“吴洞”）不是角色；不要把没出场或只在大纲里出现的人列进来。",
    "- sceneName 用本场标题对应的场景资产名（如「屋后池边」），不要自己拼地名。",
    "- propNames 只列画面里真实出现的道具资产名，没有就写 []。",
    "- 台词原文必须逐句保留进 beats，不能漏、不能改写；同一画面动作下说的台词写进同一镜的 beat。",
    "",
    '只输出 JSON：{ "shots": [...] }'
  ];
  return lines.join("\n");
}

function clampBeats(beats, durationSec) {
  const list = (Array.isArray(beats) ? beats : [])
    .map((beat) => ({
      start: Number(beat?.start) || 0,
      end: Number(beat?.end) || 0,
      text: String(beat?.text || "").trim()
    }))
    .filter((beat) => beat.text);
  if (!list.length) return [{ start: 0, end: durationSec, text: "" }];
  // 时间轴归一：整数秒、首段 0、下一段 start = 上一段 end、末段不超过时长
  let cursor = 0;
  return list.map((beat) => {
    const start = cursor;
    const end = Math.min(durationSec, Math.max(start + 1, Math.round(beat.end) || start + 1));
    cursor = end;
    return { start, end, text: beat.text };
  });
}

/** 把模型给的一条镜头修成可落盘的形状：枚举兜底、时长 1–15 秒、beats 时间轴对齐 */
export function normalizeStoryShot(raw, index) {
  const beatsRaw = Array.isArray(raw?.beats) ? raw.beats : [];
  const lastEnd = beatsRaw.reduce((max, beat) => Math.max(max, Number(beat?.end) || 0), 0);
  const durationGuess = Math.min(15, Math.max(1, Math.round(Number(raw?.durationSec) || lastEnd || 3)));
  const beats = clampBeats(beatsRaw, durationGuess);
  // 时长必须等于最后一段 beat 的结束秒（skill 是这么约定的），超了按实际时间轴收回来
  const durationSec = Math.min(15, Math.max(1, beats[beats.length - 1].end));
  const linkPrev = Boolean(raw?.linkPrev) && index > 0;
  const mode = MODES.has(String(raw?.mode)) ? String(raw.mode) : "r2v";
  const size = SIZES.has(String(raw?.size)) ? String(raw.size) : "medium";
  const camera = CAMERAS.has(String(raw?.camera)) ? String(raw.camera) : "Static Shot";
  const title = String(raw?.title || "").trim().slice(0, 10) || `镜头 ${index + 1}`;
  return {
    title,
    durationSec,
    mode,
    size,
    camera,
    linkPrev,
    transition: linkPrev ? "连续" : "切",
    continuity: String(raw?.continuity || "").trim(),
    beats,
    visual: String(raw?.visual || "").trim() || beats.map((b) => `${b.start}–${b.end}秒：${b.text}`).join("\n"),
    dialogue: String(raw?.dialogue || "").trim(),
    characterNames: (raw?.characterNames || []).map((n) => String(n).trim()).filter(Boolean),
    voiceNames: (raw?.voiceNames || []).map((n) => String(n).trim()).filter(Boolean),
    sceneName: String(raw?.sceneName || "").trim(),
    propNames: (raw?.propNames || []).map((n) => String(n).trim()).filter(Boolean),
    soundscape: String(raw?.soundscape || "").trim(),
    framePrompt: String(raw?.framePrompt || "").trim()
  };
}

/** 拆分镜的上下文：技能规则 + 本场输入（由 AI 副驾按规则产出 shots，再调 saveBoard 落盘） */
export async function boardContext({ project, chapter, script, targetSec }) {
  const text = String(script ?? scriptOf(chapter)).trim();
  if (!text) throw new Error("这一场还没有剧本：先填章节目录里的正文，或先导入剧本");
  const seconds =
    Number(targetSec) > 0
      ? Math.min(600, Math.round(Number(targetSec)))
      : Math.max(
          3,
          Math.round(
            (Number(chapter.durationSec) ||
              Math.round((chapter.shots || []).reduce((n, shot) => n + (Number(shot.length) || 0), 0) / FPS) ||
              30)
          )
        );
  const system = await rules("storyboard-board");
  const input = boardInput({ project, chapter, script: text, targetSec: seconds });
  return { system, input, targetSec: seconds };
}

/** 拆分镜结果落盘：把副驾给的 shots 规范化后写进本章 */
export function sanitizeStoryCast(project, chapter, story) {
  const assets = project.assets || [];
  const chars = assets.filter((a) => a.type === "character" && String(a.name || "").trim() !== "旁白");
  const scenes = assets.filter((a) => a.type === "scene");
  const props = assets.filter((a) => a.type === "prop");
  const allNames = new Set(assets.map((a) => String(a.name || "").trim()).filter(Boolean));
  const body = [
    story.title,
    story.visual,
    story.dialogue,
    story.framePrompt,
    ...(story.beats || []).map((b) => b.text)
  ].join("\n");
  const byLong = (list) => [...list].sort((a, b) => String(b.name).length - String(a.name).length);
  const mask = (src, list) =>
    byLong(list).reduce((out, a) => {
      const n = String(a.name || "").trim();
      return n.length >= 2 ? out.split(n).join("　") : out;
    }, src);
  const found = (list, text) =>
    byLong(list)
      .map((a) => String(a.name || "").trim())
      .filter((n) => n.length >= 2 && text.includes(n));
  const sceneInBody = found(scenes, body)[0];
  const sceneInTitle = found(scenes, String(chapter?.title || ""))[0];
  const storySceneOk = scenes.some((a) => a.name === story.sceneName);
  const sceneName = sceneInBody || sceneInTitle || (storySceneOk && allNames.has(story.sceneName) ? story.sceneName : "");
  const propNames = found(props, body);
  const scriptText = mask(
    String(chapter?.script || "").replace(/^\s*（[^）]*）\s*$/gm, ""),
    [...scenes, ...props]
  );
  const listed = new Set(story.characterNames || []);
  const fromScript = chars
    .map((a) => String(a.name || "").trim())
    .filter((n) => listed.has(n) && n.length >= 2 && scriptText.includes(n));
  const characterNames = [...new Set([...found(chars, mask(body, [...scenes, ...props])), ...fromScript])];
  const speakers = new Set();
  for (const m of `${story.dialogue}\n${(story.beats || []).map((b) => b.text).join("\n")}`.matchAll(
    /([^\s，。、“”：:]{1,8})：“/g
  )) {
    speakers.add(m[1]);
  }
  let voiceNames = [...speakers].filter((n) => allNames.has(n));
  if (!voiceNames.length) {
    voiceNames = [...new Set(story.voiceNames || [])].filter((n) => {
      if (!allNames.has(n)) return false;
      return n === "旁白" ? body.includes("旁白") : body.includes(n);
    });
  }
  return { ...story, characterNames, sceneName, propNames, voiceNames };
}

export async function saveBoard({ project, chapter, data, replace = false }) {
  const list = Array.isArray(data?.shots) ? data.shots : Array.isArray(data) ? data : [];
  if (!list.length) throw new Error("没有给到镜头（shots），按技能规则重出后再保存");
  const stories = list.map((raw, index) => sanitizeStoryCast(project, chapter, normalizeStoryShot(raw, index)));
  return applyStoryboard({ project, chapter, stories, replace });
}

/** 分镜表 → 新镜头（分镜层字段是新增的，老镜头没有也不影响出片） */
export function shotFromStory(project, story, index) {
  const now = new Date().toISOString();
  return {
    id: store.newId("shot"),
    no: index + 1,
    title: story.title,
    prompt: "",
    fields: null,
    aspect: null,
    length: Math.round(story.durationSec * FPS),
    firstFrame: null,
    from3d: null,
    preview: null,
    final: null,
    mode: story.mode,
    size: story.size,
    camera: story.camera,
    beats: story.beats,
    dialogue: story.dialogue,
    continuity: story.continuity,
    linkPrev: story.linkPrev,
    transition: story.transition,
    framePrompt: story.framePrompt,
    soundscape: story.soundscape,
    visual: story.visual,
    characterNames: story.characterNames,
    voiceNames: story.voiceNames,
    sceneName: story.sceneName,
    propNames: story.propNames,
    createdAt: now,
    updatedAt: now
  };
}

/** 落盘：replace=true 时整章镜头换成新的（旧镜头连目录一起丢，慎用） */
export async function applyStoryboard({ project, chapter, stories, replace = false }) {
  const made = stories.map((story, i) => shotFromStory(project, story, i));
  chapter.shots = replace ? made : [...(chapter.shots || []), ...made];
  chapter.shots.forEach((shot, i) => (shot.no = i + 1));
  await store.saveProject(project);
  return made;
}

/* ---------------- ② 单镜出提示词 ---------------- */

/**
 * 本镜用到的音色参考：已有 <Audio N> 声明的沿用原号，其余按出场顺序补号。
 * H3 只有 6 个音色座位（1..6），超出的不写。
 */
function audioCatalogOf(project, shot, cast) {
  const chars = (project.assets || []).filter((asset) => asset.type === "character" && String(asset.name || "").trim());
  const byName = new Map(chars.map((asset) => [String(asset.name).trim(), asset]));
  const hasVoice = (asset) => Boolean(String(asset?.voice?.desc || "").trim() || String(asset?.voice?.referenceFile || "").trim());
  const prompt = String(shot.prompt || "");
  const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const seatOf = new Map();
  for (const asset of chars) {
    const name = String(asset.name).trim();
    const hit = new RegExp(`<Audio\\s*(\\d+)\\s*>[^\\n]{0,60}?${escape(name)}`).exec(prompt);
    if (hit) seatOf.set(name, Number(hit[1]));
  }
  const text = [
    ...(Array.isArray(shot.beats) ? shot.beats.map((beat) => String(beat?.text || "")) : []),
    String(shot.dialogue || ""),
    String(shot.title || ""),
    prompt
  ].join("\n");
  const wanted = [];
  const add = (name) => {
    const key = String(name || "").trim();
    const asset = key && byName.get(key);
    if (asset && hasVoice(asset) && !wanted.includes(key)) wanted.push(key);
  };
  (shot.voiceNames || []).forEach(add);
  for (const asset of cast) if (asset.type === "character") add(asset.name);
  for (const asset of chars) if (hasVoice(asset) && text.includes(String(asset.name).trim())) add(asset.name);
  for (const name of seatOf.keys()) if (!wanted.includes(name)) wanted.push(name);
  const used = new Set(seatOf.values());
  const items = [];
  for (const name of wanted) {
    let seat = seatOf.get(name);
    if (!seat) {
      seat = 1;
      while (used.has(seat)) seat += 1;
      if (seat > 6) continue;
      used.add(seat);
    }
    if (seat > 6 || seat < 1) continue;
    const asset = byName.get(name);
    items.push({ no: seat, name, desc: String(asset?.voice?.desc || "").trim(), assetId: asset.id });
  }
  return items.sort((a, b) => a.no - b.no);
}

export function shotModeOf(shot, cast, hasAudio = false) {
  const mode = String(shot.mode || "");
  if (shot.firstFrame || mode === "i2v") return "i2v";
  if (mode === "fl2v") return "fl2v";
  // 带参考图/参考音色的镜头，H3 要的是 r2v 六段参考生；旧数据里存的 t2v 不再信
  return cast.length || hasAudio ? "r2v" : "t2v";
}

export function shotInput({ project, chapter, shot, extra }) {
  const cast = castOf(project, shot, chapter);
  const audio = audioCatalogOf(project, shot, cast);
  const mode = shotModeOf(shot, cast, audio.length > 0);
  // 首帧 / 尾帧会先占掉第一个参考槽（tela 的 ref 顺序是 [首帧, 参考图…]），
  // 所以参考素材的编号要从它后面起；否则词里的「图1」和真正塞进槽 1 的图会对错。
  const base = shot.firstFrame || shot.useTail ? 1 : 0;
  const catalog = cast.map((asset, i) => ({
    no: i + 1 + base,
    category: CATEGORY[asset.type] || "参考图",
    name: String(asset.name || "").trim(),
    desc: String(asset.desc || "").trim()
  }));
  const durationSec = Math.max(1, Math.round((Number(shot.length) || 124) / FPS));
  const payload = {
    shot: {
      mode,
      beats: shot.beats || [{ start: 0, end: durationSec, text: String(shot.prompt || "").trim() || shot.title || "" }],
      soundscape: shot.soundscape || "",
      size: shot.size || "medium",
      camera: shot.camera || "Static Shot",
      continuity: shot.continuity || "",
      linkPrev: Boolean(shot.linkPrev),
      durationSec,
      dialogue: shot.dialogue || ""
    },
    script: scriptOf(chapter),
    referenceCatalog: catalog,
    audioCatalog: audio.map((item) => ({ no: item.no, name: item.name, desc: item.desc })),
    currentPrompt: String(shot.prompt || "").trim(),
    extra: String(extra || "").trim()
  };
  const head = [
    "【本镜参考素材】",
    ...(base ? ["图1 是本镜首帧（取自上一镜尾帧或项目首帧），它也占 <Picture 1>：词里不要再用 <Picture 1> 指别的东西。"] : []),
    catalog.length
      ? catalog.map((item) => `图${item.no} 是${item.category}${item.name}${item.desc ? `：${item.desc}` : ""}`).join("\n")
      : base
      ? "（没有其它参考素材）"
      : "（本镜没有参考素材）",
    ...(audio.length
      ? [
          "",
          "【本镜音色参考】",
          ...audio.map((item) => `音频${item.no} 是角色${item.name} 的音色参考${item.desc ? `：${item.desc}` : ""}`)
        ]
      : []),
    ""
  ].join("\n");
  return { input: `${head}\n只许用上面给出的图号与音频号指代参考素材：清单里没有的东西用文字描述，不要自己新编 <Picture N> 或 <Audio N>；也不要另外抄一份「参考图清单」，出片时系统会照实际塞进槽位的图补。\n${JSON.stringify(payload, null, 2)}`, mode, cast, catalog, audio, durationSec, base };
}

function joinLines(items, withLabel) {
  return (Array.isArray(items) ? items : [])
    .map((item) => (withLabel ? `${String(item?.label || "").trim()} ${String(item?.text || "").trim()}`.trim() : String(item?.text || "").trim()))
    .filter(Boolean)
    .join("\n");
}

function stamp(seconds) {
  return `00:${String(Math.round(Number(seconds) || 0)).padStart(2, "0")}.000`;
}

/** 音色保留句里不能出现 <d> 标签：模型会把规则本身当台词念。只清规则句，不动正文对白 */
export function stripDialogueTagInAudioRule(line) {
  return String(line || "")
    .replace(/说出\s*[`]?<d>[`]?\s*里的?\s*(旁白)?\s*台词/g, "说出$1台词")
    .replace(/说出\s*里的?\s*(旁白)?\s*台词/g, "说出$1台词")
    .replace(/[`]?<\/?d>[`]?/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** 有台词的内容必须用 <d>…</d> 包起来；按剧本对白里中文引号的原句定位，已经包好的不重复动 */
export function wrapDialogueTags(text, dialogue) {
  const quotes = [...String(dialogue || "").matchAll(/[“"]([^”"]+)[”"]/g)]
    .map((m) => String(m[1] || "").trim())
    .filter(Boolean);
  let out = String(text || "");
  for (const quote of quotes) {
    const escaped = quote.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`<d>[^<]*${escaped}[^<]*</d>`, "s").test(out)) continue;
    const idx = out.indexOf(quote);
    if (idx < 0) continue;
    let start = idx;
    const prefix = out.slice(Math.max(0, idx - 12), idx);
    const m = prefix.match(/\[Chinese\]\s*$/);
    if (m) start = idx - m[0].length;
    out = `${out.slice(0, start)}<d>${out.slice(start, idx + quote.length)}</d>${out.slice(idx + quote.length)}`;
  }
  return out;
}

/**
 * 按 H3 的时间轴拼法：一个 [Shot N] 只写一次；同一个 [Shot N] 下不再写时间码。
 * 时间码在 H3 里是「切点」——同一台机位的中段要是也写上 00:02.000，模型会在那儿重新构图，
 * 一条固定机位的镜头里硬切一下（帧间差从 1.5 跳到 30+，观感就是“画面抖了一下”）。
 */
function timelineText(items) {
  const out = [];
  let current = "";
  let wroteAny = false;
  for (const item of Array.isArray(items) ? items : []) {
    const text = String(item?.text || "").trim();
    if (!text) continue;
    const tag = String(item?.shot || "").trim();
    if (tag && tag !== current) {
      const changed = Boolean(current);
      current = tag;
      out.push(tag);
      // 只有换镜（确实切）才标时间点；首个 [Shot 1] 按 H3 规范不写时间戳
      if (changed) out.push(`${stamp(item.start)}–${stamp(item.end)}`);
    }
    out.push(text);
    wroteAny = true;
  }
  return wroteAny ? out.join("\n") : "";
}

/** 模型回的 h3Prompt → 落盘字段：prompt 是投给视频模型的纯文本，fields 是六段编辑器那套 */
export function promptFieldsOf(h3, mode) {
  if (mode === "r2v") {
    const subject_definitions = joinLines(h3?.subject_definitions, true);
    const retention_analysis = joinLines(h3?.retention_analysis, true)
      .replace(/^(\s*<Audio\s*(\d+)\s*>)\s*reference\s*[-—–]?/gm, "$1: reference -")
      .split("\n")
      .map((line) => (/<Audio\s*\d+>/.test(line) ? stripDialogueTagInAudioRule(line) : line))
      .join("\n");
    const hasAudio = /<Audio\s*\d+>/.test(subject_definitions) || /<Audio\s*\d+>/.test(retention_analysis);
    let summary = String(h3?.summary || "").trim();
    if (!/\[reference generation\]/i.test(summary)) summary = `[reference generation] ${summary}`.trim();
    if (hasAudio && !/\[audio reference\]/i.test(summary)) summary = `${summary} [audio reference]`.trim();
    const fields = {
      subject_definitions,
      summary,
      retention_analysis,
      detailed_description: timelineText(h3?.detailed_description),
      overall_soundscape: String(h3?.overall_soundscape || "").trim(),
      non_diegetic_music: String(h3?.non_diegetic_music || "").trim()
    };
    if (!fields.subject_definitions || !fields.detailed_description) throw new Error("模型没给全六段：缺 subject_definitions 或 detailed_description");
    const prompt = [
      `subject_definitions:\n${fields.subject_definitions}`,
      `summary:\n${fields.summary || "N/A"}`,
      `retention_analysis:\n${fields.retention_analysis || "N/A"}`,
      `detailed_description:\n${fields.detailed_description}`,
      `overall_soundscape:\n${fields.overall_soundscape || "N/A"}`,
      `non_diegetic_music:\n${fields.non_diegetic_music || "N/A"}`
    ].join("\n\n");
    return { prompt, fields };
  }
  const instruction = String(h3?.instruction || "").trim();
  const fields = {
    instruction,
    integrated_multimodal_description: timelineText(h3?.integrated_multimodal_description),
    overall_soundscape: String(h3?.overall_soundscape || "").trim(),
    non_diegetic_music: String(h3?.non_diegetic_music || "").trim()
  };
  if (!fields.integrated_multimodal_description) throw new Error("模型没给出 integrated_multimodal_description 正文");
  const prompt = [
    ...(instruction ? [`instruction:\n${instruction}`] : []),
    `integrated_multimodal_description:\n${fields.integrated_multimodal_description}`,
    `overall_soundscape:\n${fields.overall_soundscape || "N/A"}`,
    `non_diegetic_music:\n${fields.non_diegetic_music || "N/A"}`
  ].join("\n\n");
  return { prompt, fields };
}

/** 对一遍 H3 必需要素：段名齐、每张参考图都定义了、每个音色都写成 <Audio N>、每句台词都包了 <d> */
function missingParts(prompt, mode, catalog, audio, dialogue) {
  const missing = [];
  const keys =
    mode === "r2v"
      ? ["subject_definitions", "summary", "retention_analysis", "detailed_description", "overall_soundscape", "non_diegetic_music"]
      : ["integrated_multimodal_description", "overall_soundscape", "non_diegetic_music"];
  for (const key of keys) {
    if (!new RegExp(`^${key}:\\s*$`, "m").test(prompt)) missing.push(`缺少 ${key}: 段`);
  }
  for (const item of catalog) {
    if (!new RegExp(`<Picture\\s*${item.no}\\s*>`).test(prompt)) missing.push(`图${item.no}（${item.category}${item.name}）没有在提示词里用 <Picture ${item.no}> 定义`);
  }
  for (const item of audio) {
    if (!new RegExp(`^\\s*<Audio\\s*${item.no}\\s*>`, "m").test(prompt)) missing.push(`音频${item.no}（${item.name} 的音色参考）没有写成 <Audio ${item.no}> 声明`);
  }
  for (const quote of dialogueQuotes(dialogue)) {
    const escaped = quote.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (!new RegExp(`<d>[^<]*${escaped}[^<]*</d>`, "s").test(prompt)) missing.push(`台词「${quote.slice(0, 16)}${quote.length > 16 ? "…" : ""}」没有用 <d>…</d> 包起来`);
  }
  return missing;
}

function dialogueQuotes(dialogue) {
  return [...String(dialogue || "").matchAll(/[“"]([^”"]+)[”"]/g)]
    .map((m) => String(m[1] || "").trim())
    .filter(Boolean);
}

function withDialogueTags(packed, shot) {
  for (const key of Object.keys(packed?.fields || {})) {
    if (typeof packed.fields[key] === "string") packed.fields[key] = wrapDialogueTags(packed.fields[key], shot.dialogue);
  }
  if (packed) packed.prompt = wrapDialogueTags(packed.prompt, shot.dialogue);
  return packed;
}

/** 单镜出词上下文：技能规则 + 本镜输入 */
export async function shotPromptContext({ project, chapter, shot, extra }) {
  const { input, mode, cast, catalog, audio, base } = shotInput({ project, chapter, shot, extra });
  const system = await rules("storyboard-shot-zh");
  return { system, input, mode };
}

/** 校验副驾给的单镜提示词并写回分镜台（prompt + 六段 + mode） */
export async function writeShotPrompt({ project, chapter, shot, extra, data }) {
  const { input, mode, cast, catalog, audio, base } = shotInput({ project, chapter, shot, extra });
  const h3 = data?.h3Prompt || data;
  let packed;
  let problems = [];
  try {
    packed = withDialogueTags(promptFieldsOf(h3, mode), shot);
    problems = missingParts(packed.prompt, mode, catalog, audio, shot.dialogue);
  } catch (error) {
    problems = [String(error?.message || error)];
  }
  if (problems.length || !packed) throw new Error(`提示词不符合 H3 要素：${(problems.length ? problems : ["格式无法解析"]).join("；")}。参照 shot_prompt_context 的输入与 storyboard-shot-zh 规则修正后重调 shot_prompt_save。`);
  const { prompt, fields } = packed;
  // 把模型自抄的「图N=文件名」清单删掉、把正文里的图号归一到本台槽位，并钉在镜头上
  const pinned = normalizeRefs(project, prompt, base);
  shot.prompt = pinned.prompt;
  shot.fields = fields;
  shot.mode = mode;
  shot.refPlan = pinned.plan.length
    ? pinned.plan
    : catalog.map((item, i) => ({ no: item.no, assetId: cast[i].id, name: item.name, category: item.category }));
  shot.refBase = base;
  // 出词时认出来的资产回填到分镜层，后面再出词/拆镜就不用重新猜
  if (!Array.isArray(shot.characterNames) || !shot.characterNames.length) {
    const names = cast.filter((asset) => asset.type === "character").map((asset) => String(asset.name || "").trim()).filter(Boolean);
    if (names.length) shot.characterNames = names;
  }
  if (!shot.sceneName) {
    const scene = cast.find((asset) => asset.type === "scene");
    if (scene) shot.sceneName = String(scene.name || "").trim();
  }
  if (!Array.isArray(shot.propNames) || !shot.propNames.length) {
    const names = cast.filter((asset) => asset.type === "prop").map((asset) => String(asset.name || "").trim()).filter(Boolean);
    if (names.length) shot.propNames = names;
  }
  if (audio.length) shot.voiceNames = audio.map((item) => item.name);
  const sec = promptDurationSec(shot.prompt, fields);
  if (sec > 0) shot.length = Math.round(sec * FPS);
  shot.updatedAt = new Date().toISOString();
  await store.saveProject(project);
  return { shot, mode, prompt, fields };
}
