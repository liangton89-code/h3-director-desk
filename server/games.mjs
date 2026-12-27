// 互动影游 · 独立作品库（跟短剧项目解耦）
//
// 一件作品 = data/interactive/<gid>/ 下的一份 game.json + story.json + media/
// 素材是「拷进来」的：从短剧分镜导入时把片源复制到作品自己的 media 目录，
// 之后作品就是自包含的——短剧项目删了、出片覆盖了，都不影响已经做好的互动影游。
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import express from "express";
import multer from "multer";
import archiver from "archiver";
import * as store from "./store.mjs";
import * as ingest from "./ingest.mjs";
import * as gen from "./gen.mjs";
import * as llm from "./llm.mjs";
import * as tela from "./tela.mjs";
import { probeDuration, probeSize, extractTail, extractFrame, runFfmpeg } from "./ffmpeg.mjs";
import { normalizeStory, validateStory, storyStats, autoLayout, STORY_VERSION } from "./interactive.mjs";

const nowIso = () => new Date().toISOString();
const nid = (prefix) => `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const ASPECTS = ["16:9", "9:16", "1:1", "4:3", "3:2"];

/** 上传文件：剧本/字幕/表格都当纯内存读，32MB 够放几十万字 */
const ingestUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 32 * 1024 * 1024 } });
/** 素材库上传单张图：64MB 够放 4K 定帧 */
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 64 * 1024 * 1024 } });

/** multer 把文件名按 latin1 解，中文会变乱码；能转回 UTF-8 就转 */
function uploadName(file) {
  const raw = String(file?.originalname || "上传文件");
  try {
    const fixed = Buffer.from(raw, "latin1").toString("utf8");
    const looksBroken = /[\u00c0-\u00ff]/.test(raw);
    if (looksBroken && !fixed.includes("\uFFFD")) return fixed;
  } catch {
    /* 原样 */
  }
  return raw;
}

export const GAMES_DIR = path.join(store.DATA_DIR, "interactive");

/** 素材按扩展名分类，界面用来决定画缩略图还是放个图标 */
const MEDIA_KIND = [
  ["video", /\.(mp4|webm|mov|m4v|mkv)$/i],
  ["image", /\.(png|jpe?g|webp|gif|bmp)$/i],
  ["audio", /\.(wav|mp3|m4a|aac|ogg|flac)$/i]
];
export function mediaKind(rel) {
  const hit = MEDIA_KIND.find(([, re]) => re.test(String(rel || "")));
  return hit ? hit[0] : "other";
}

/* ---------------- 路径 ---------------- */

export function gameDir(id) {
  return path.join(GAMES_DIR, String(id || ""));
}
export function metaFile(id) {
  return path.join(gameDir(id), "game.json");
}
export function storyFile(id) {
  return path.join(gameDir(id), "story.json");
}
export function mediaDir(id) {
  return path.join(gameDir(id), "media");
}
export function mediaBase(id) {
  return `/interactive-media/${encodeURIComponent(String(id))}/`;
}
export function toMediaUrl(id, rel) {
  const clean = String(rel || "").split("\\").join("/");
  return clean ? mediaBase(id) + clean.split("/").map(encodeURIComponent).join("/") : "";
}
export function mediaAbs(id, rel) {
  const base = mediaDir(id);
  const abs = path.resolve(base, String(rel || ""));
  const back = path.relative(base, abs);
  if (!back || back.startsWith("..") || path.isAbsolute(back)) throw store.httpError(400, "非法素材路径");
  return abs;
}

/* ---------------- 作品元信息 ---------------- */

function cleanMeta(input = {}) {
  const now = nowIso();
  return {
    id: String(input.id || store.newId("game")),
    title: String(input.title || "未命名互动影游").slice(0, 120),
    intro: String(input.intro || "").slice(0, 600),
    aspect: ASPECTS.includes(input.aspect) ? input.aspect : "16:9",
    cover: String(input.cover || ""),
    /** 这部作品的「生产项目」：素材库与分镜编辑台都用这个项目（短剧那套界面） */
    projectId: String(input.projectId || ""),
    createdAt: String(input.createdAt || now),
    updatedAt: String(input.updatedAt || now)
  };
}

export async function loadGame(id) {
  const meta = await store.readJson(metaFile(id), null);
  if (!meta) throw store.httpError(404, "互动影游不存在");
  return cleanMeta(meta);
}

export async function saveGameMeta(game) {
  const clean = cleanMeta({ ...game, updatedAt: nowIso() });
  await fsp.mkdir(gameDir(clean.id), { recursive: true });
  await store.writeJson(metaFile(clean.id), clean);
  return clean;
}

export async function listGames() {
  await fsp.mkdir(GAMES_DIR, { recursive: true });
  const entries = await fsp.readdir(GAMES_DIR, { withFileTypes: true }).catch(() => []);
  const out = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const meta = await store.readJson(metaFile(entry.name), null);
    if (!meta) continue;
    const raw = await store.readJson(storyFile(entry.name), null);
    const stats = raw ? storyStats(normalizeStory(raw, { projectId: entry.name })) : null;
    out.push({
      ...cleanMeta(meta),
      coverUrl: meta.cover ? toMediaUrl(meta.id, meta.cover) : "",
      stats
    });
  }
  return out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

/* ---------------- story ---------------- */

export function blankStory(game, opts = {}) {
  const now = nowIso();
  const startId = nid("n");
  const endId = nid("n");
  return {
    version: STORY_VERSION,
    id: nid("story"),
    projectId: game.id,
    title: opts.title || game.title,
    intro: game.intro || "",
    aspect: game.aspect || "16:9",
    cover: game.cover || "",
    source: opts.source || "blank",
    startNodeId: startId,
    variables: [],
    items: [],
    nodes: [
      {
        id: startId,
        code: "01",
        title: "开场",
        kind: "scene",
        dialogue: "",
        speaker: "",
        media: { kind: "none", rel: "", posterRel: "", audioRel: "", durationMs: 8000 },
        next: endId,
        choices: [],
        events: [],
        position: { x: 80, y: 80 }
      },
      {
        id: endId,
        code: "02",
        title: "结局 · 未命名",
        kind: "ending",
        dialogue: "",
        speaker: "",
        media: { kind: "none", rel: "", posterRel: "", audioRel: "", durationMs: 0 },
        next: "",
        choices: [],
        events: [],
        position: { x: 400, y: 80 }
      }
    ],
    createdAt: now,
    updatedAt: now
  };
}

export async function loadStory(game) {
  const raw = await store.readJson(storyFile(game.id), null);
  if (!raw) return null;
  return normalizeStory(raw, { projectId: game.id });
}

export async function saveStory(game, story) {
  const clean = normalizeStory({ ...story, projectId: game.id, updatedAt: nowIso() }, { projectId: game.id });
  await fsp.mkdir(gameDir(game.id), { recursive: true });
  await store.writeJson(storyFile(game.id), clean);
  await saveGameMeta({ ...game, title: clean.title || game.title, aspect: clean.aspect || game.aspect, cover: clean.cover || "" });
  return clean;
}

export async function ensureStory(game) {
  const existing = await loadStory(game);
  if (existing) return existing;
  const story = blankStory(game);
  await store.writeJson(storyFile(game.id), story);
  return story;
}

export async function createGame({ title, intro, aspect } = {}) {
  await fsp.mkdir(GAMES_DIR, { recursive: true });
  const game = await saveGameMeta({ id: store.newId("game"), title: title || "未命名互动影游", intro, aspect });
  const story = blankStory(game);
  await store.writeJson(storyFile(game.id), story);
  return game;
}

export async function deleteGame(id) {
  await fsp.rm(gameDir(id), { recursive: true, force: true });
  return { ok: true };
}

export async function duplicateGame(id) {
  const src = await loadGame(id);
  const copy = await createGame({ title: `${src.title} 副本`, intro: src.intro, aspect: src.aspect });
  const story = await loadStory(src);
  if (story) {
    /* 副本要建自己的生产项目，别把镜头绑到原作品的项目上 */
    const detached = {
      ...story,
      title: copy.title,
      projectId: copy.id,
      nodes: (story.nodes || []).map((node) => ({ ...node, link: null }))
    };
    await store.writeJson(storyFile(copy.id), normalizeStory(detached, { projectId: copy.id }));
  }
  // 素材整份复制
  const from = mediaDir(id);
  if (fs.existsSync(from)) await fsp.cp(from, mediaDir(copy.id), { recursive: true });
  if (src.cover) await saveGameMeta({ ...copy, cover: src.cover });
  return loadGame(copy.id);
}

/* ---------------- 素材 ---------------- */

export async function listMedia(game) {
  const base = mediaDir(game.id);
  const out = [];
  const walk = async (dir, prefix) => {
    const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(abs, prefix ? `${prefix}/${entry.name}` : entry.name);
      } else {
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        const stat = await fsp.stat(abs).catch(() => null);
        out.push({ rel, size: stat?.size || 0, url: toMediaUrl(game.id, rel) });
      }
    }
  };
  await walk(base, "");
  return out.sort((a, b) => b.size - a.size);
}

/** 把一个绝对路径的文件拷进作品素材目录，返回作品内相对路径 */
async function copyIntoGame(game, absSource, hint) {
  if (!fs.existsSync(absSource)) return "";
  const ext = path.extname(absSource) || "";
  const stem = store.safeName(hint || path.basename(absSource, ext), "media");
  let rel = `shots/${stem}${ext}`;
  let seq = 1;
  // 同名不同内容时换个后缀，别覆盖别人
  while (fs.existsSync(mediaAbs(game.id, rel))) {
    const exist = path.join(mediaDir(game.id), rel);
    const [a, b] = await Promise.all([fsp.stat(exist).catch(() => null), fsp.stat(absSource).catch(() => null)]);
    if (a && b && a.size === b.size) return rel; // 同一份文件，直接复用
    seq += 1;
    rel = `shots/${stem}-${seq}${ext}`;
  }
  await fsp.mkdir(path.dirname(mediaAbs(game.id, rel)), { recursive: true });
  await fsp.copyFile(absSource, mediaAbs(game.id, rel));
  return rel;
}

/**
 * 主线上的「上一关」：谁默认指向它，取第一个非结局节点；没有就找带选项指过来的。
 * 尾帧承接要的正是这一层关系，不是画布位置。
 */
function prevNodeOf(story, node) {
  const direct = story.nodes.filter((n) => n.next === node.id && n.kind !== "ending");
  if (direct.length) return direct[0];
  const viaChoice = story.nodes.filter((n) => (n.choices || []).some((c) => c.targetNodeId === node.id));
  return viaChoice[0] || null;
}

/** 读视频分辨率，读不到返回 null（拼接、超分展示用） */
async function probeSizeSafe(abs) {
  const size = await probeSize(abs).catch(() => null);
  return size && size.width ? size : null;
}

/** 抽一帧尾帧存进作品素材，返回作品内相对路径（抽不出来就返回空） */
async function tailFrameOf(game, videoAbs, hint) {
  if (!videoAbs || !fs.existsSync(videoAbs)) return "";
  const tmp = path.join(os.tmpdir(), `h3-tail-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.jpg`);
  try {
    await extractTail(videoAbs, tmp);
    if (!fs.existsSync(tmp)) return "";
    return await copyIntoGame(game, tmp, hint);
  } catch {
    return "";
  } finally {
    fsp.rm(tmp, { force: true }).catch(() => {});
  }
}

function pickShotMedia(shot, source) {  const order = source === "final" ? ["final"] : source === "preview" ? ["preview"] : source === "upscale" ? ["upscale"] : ["final", "preview", "upscale"];
  for (const key of order) {
    const ref = shot[key];
    if (ref?.rel) return { ref, source: key };
  }
  return null;
}

/* ---------------- 从短剧项目导入 ---------------- */

/**
 * 把某个项目的分镜导入成互动影游的剧情节点。
 * 素材会复制进作品自己的 media/，导入后与短剧项目无关。
 * mode: "replace" 重建整部 / "append" 接在现有剧情后面
 */
export async function importShots(game, project, opts = {}) {
  const source = ["auto", "final", "preview", "upscale"].includes(opts.source) ? opts.source : "auto";
  const mode = opts.mode === "append" ? "append" : "replace";
  const chapterIds = Array.isArray(opts.chapterIds) && opts.chapterIds.length ? new Set(opts.chapterIds) : null;

  const story = (await loadStory(game)) || blankStory(game);
  const imported = [];
  let seq = 0;

  for (const chapter of project.chapters || []) {
    if (chapterIds && !chapterIds.has(chapter.id)) continue;
    for (const shot of chapter.shots || []) {
      const pick = pickShotMedia(shot, source);
      seq += 1;
      const code = `${String((project.chapters || []).indexOf(chapter) + 1).padStart(2, "0")}-${String(shot.no || seq).padStart(2, "0")}`;
      let rel = "";
      let durationMs = 0;
      if (pick) {
        const abs = store.mediaAbsPath(project.id, pick.ref.rel);
        const seconds = await probeDuration(abs).catch(() => 0);
        durationMs = Math.round((seconds || (shot.length || 80) / 25) * 1000);
        rel = await copyIntoGame(game, abs, `${code}-${shot.title || path.basename(abs, path.extname(abs))}`);
      }
      imported.push({
        id: nid("n"),
        code,
        title: shot.title || `镜头 ${seq}`,
        kind: "scene",
        dialogue: String(shot.dialogue || ""),
        speaker: String((shot.characterNames || [])[0] || ""),
        media: {
          kind: rel ? "video" : "none",
          rel,
          posterRel: "",
          audioRel: "",
          durationMs,
          shotId: shot.id || "",
          chapterId: chapter.id || "",
          source: pick?.source || "",
          sourceProjectId: project.id
        },
        shotId: shot.id || "",
        next: "",
        choices: [],
        events: [],
        position: { x: 80 + seq * 300, y: 80 }
      });
    }
  }

  const endingId = nid("n");
  const ending = {
    id: endingId,
    code: String(imported.length + 1).padStart(2, "0"),
    title: "结局 · 未命名",
    kind: "ending",
    dialogue: "",
    speaker: "",
    media: { kind: "none", rel: "", posterRel: "", audioRel: "", durationMs: 0 },
    next: "",
    choices: [],
    events: [],
    position: { x: 80 + (imported.length + 1) * 300, y: 80 }
  };

  if (mode === "append") {
    const keep = story.nodes.filter((n) => n.kind !== "ending");
    // 现有最后一个节点挂到新导入的第一条上（只有它原来没出口时才接）
    const last = keep[keep.length - 1];
    if (last && !last.next && !(last.choices || []).length && imported.length) last.next = imported[0].id;
    // 原有结局保留在后面
    const oldEndings = story.nodes.filter((n) => n.kind === "ending");
    story.nodes = [...keep, ...imported, ...(oldEndings.length ? oldEndings : [ending])];
    if (!oldEndings.length) story.nodes.push(ending);
  } else {
    imported.forEach((node, index) => {
      node.next = index < imported.length - 1 ? imported[index + 1].id : endingId;
    });
    story.nodes = imported.length ? [...imported, ending] : [ending];
    story.startNodeId = imported.length ? imported[0].id : endingId;
    story.source = "shots";
  }

  autoLayout(story);
  const saved = await saveStory(game, story);
  return { story: saved, imported: imported.length };
}

/** 短剧那边重新出片后，把作品里引用的镜头片源换成最新版 */
export async function syncMedia(game, source = "auto") {
  const story = await ensureStory(game);
  let changed = 0;
  for (const node of story.nodes) {
    if (!node.media?.shotId || !node.media?.sourceProjectId) continue;
    let project;
    try {
      project = await store.loadProject(node.media.sourceProjectId);
    } catch {
      continue;
    }
    const found = store.findShot(project, node.media.shotId);
    if (!found) continue;
    const pick = pickShotMedia(found.shot, source);
    if (!pick) continue;
    const abs = store.mediaAbsPath(project.id, pick.ref.rel);
    if (!fs.existsSync(abs)) continue;
    const rel = await copyIntoGame(game, abs, path.basename(node.media.rel || abs, path.extname(node.media.rel || abs)));
    const seconds = await probeDuration(mediaAbs(game.id, rel)).catch(() => 0);
    if (rel && rel !== node.media.rel) {
      node.media.rel = rel;
      changed += 1;
    }
    if (seconds) node.media.durationMs = Math.round(seconds * 1000);
    node.media.source = pick.source;
  }
  const saved = await saveStory(game, story);
  return { story: saved, changed };
}

/* ---------------- 绑定短剧镜头：图 / 片在短剧那边做，互动这边只管玩法 ---------------- */

/** 镜头首帧指的是哪张资产图（没指就返回 null） */
function firstFrameAsset(project, shot) {
  const plan = shot.firstFrame;
  if (!plan) return null;
  if (plan.type === "file" && plan.file) return { name: path.basename(plan.file), rel: plan.file };
  if (plan.type !== "asset" || !plan.assetId) return null;
  const asset = (project.assets || []).find((item) => item.id === plan.assetId);
  if (!asset) return null;
  const variant = (asset.variants || []).find((v) => v.id === plan.variantId) || (asset.variants || []).slice(-1)[0];
  const file = variant?.file || asset.cover || "";
  if (!file) return null;
  const rel = String(file).includes("/") ? String(file) : `assets/${asset.id}/${file}`;
  return { name: asset.name || "首帧图", rel };
}

/** 短剧项目里可绑的东西：章 → 镜，每镜现在有什么素材 */
export async function shotOptions(projectId) {
  const project = await store.loadProject(String(projectId));
  const chapters = (project.chapters || []).map((chapter, chapterIndex) => ({
    id: chapter.id,
    title: chapter.title || `第 ${chapterIndex + 1} 章`,
    shots: (chapter.shots || []).map((shot, shotIndex) => {
      const firstImage = firstFrameAsset(project, shot);
      return {
        shotId: shot.id,
        code: `${String(chapterIndex + 1).padStart(2, "0")}-${String(shot.no || shotIndex + 1).padStart(2, "0")}`,
        title: shot.title || `镜头 ${shotIndex + 1}`,
        no: shot.no || shotIndex + 1,
        hasPreview: Boolean(shot.preview?.rel),
        hasFinal: Boolean(shot.final?.rel),
        hasUpscale: Boolean(shot.upscale?.rel),
        hasFirstImage: Boolean(firstImage),
        firstImageName: firstImage?.name || ""
      };
    })
  }));
  return { project: { id: project.id, title: project.title, aspect: project.aspect || "16:9" }, chapters };
}

/** 从短剧镜头取一张图：有片就抽第一帧（就是这一镜的分镜图 / 定帧），没片就用首帧资产图 */
async function imageFromShot(project, shot, hint) {
  const pick = pickShotMedia(shot, "auto");
  if (pick) {
    const abs = store.mediaAbsPath(project.id, pick.ref.rel);
    if (fs.existsSync(abs)) {
      const tmp = path.join(os.tmpdir(), `h3-shot-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.jpg`);
      try {
        await extractFrame(abs, tmp, 0.08);
        if (fs.existsSync(tmp)) return { abs: tmp, from: `片首帧（${pick.source}）`, tmp };
      } catch {
        /* 抽不出来就走资产图 */
      }
    }
  }
  const asset = firstFrameAsset(project, shot);
  if (asset) {
    const abs = store.mediaAbsPath(project.id, asset.rel);
    if (fs.existsSync(abs)) return { abs, from: `资产图：${asset.name}` };
  }
  return null;
}

const shotCode = (shot, chapterIndex, shotIndex) =>
  `${String(chapterIndex + 1).padStart(2, "0")}-${String(shot.no || shotIndex + 1).padStart(2, "0")}`;
const SHOT_LABEL = (chapter, shot, chapterIndex, shotIndex) =>
  `${shotCode(shot, chapterIndex, shotIndex)} ${shot.title || "镜头"}`.trim();

/** 把一个节点绑到某条短剧镜头上（shotId 传空 = 解绑） */
export async function linkNodeToShot(game, story, node, projectId, shotId) {
  if (!shotId) {
    node.link = null;
    node.media = { ...(node.media || {}), shotId: "", chapterId: "", sourceProjectId: "" };
    return { ok: true, unlinked: true };
  }
  const project = await store.loadProject(String(projectId));
  const found = store.findShot(project, String(shotId));
  if (!found) throw store.httpError(404, "短剧项目里没这条镜头");
  const chapterIndex = (project.chapters || []).indexOf(found.chapter);
  const shotIndex = (found.chapter.shots || []).indexOf(found.shot);
  node.link = {
    projectId: project.id,
    projectTitle: project.title || "",
    chapterId: found.chapter.id || "",
    shotId: found.shot.id,
    label: SHOT_LABEL(found.chapter, found.shot, chapterIndex, shotIndex)
  };
  node.media = {
    ...(node.media || {}),
    shotId: found.shot.id,
    chapterId: found.chapter.id || "",
    sourceProjectId: project.id
  };
  return { ok: true, link: node.link };
}

/** 只走主干：从起点顺着 next / 第一个选项，到第一个结局或岔开为止 */
function trunkNodes(story) {
  const out = [];
  const seen = new Set();
  let cursor = story.nodes.find((n) => n.id === story.startNodeId) || story.nodes[0];
  while (cursor && !seen.has(cursor.id) && cursor.kind !== "ending") {
    seen.add(cursor.id);
    out.push(cursor);
    const nextId = cursor.next || (cursor.choices || [])[0]?.targetNodeId || "";
    cursor = story.nodes.find((n) => n.id === nextId) || null;
  }
  return out;
}

/** 主线顺序（主干 + 剩下没走到的支线，按 code 补在后面） */
function mainlineNodes(story) {
  const out = trunkNodes(story);
  const seen = new Set(out.map((n) => n.id));
  for (const node of story.nodes) if (!seen.has(node.id)) out.push(node);
  return out;
}

/** 自然序比 code：01 < 01.2 < 01.10 < 02 */
function codeRank(code) {
  return String(code || "")
    .split(".")
    .map((part) => String(Number(part) || 0).padStart(4, "0"))
    .join(".");
}

/**
 * 按顺序自动绑定：把「关卡 / 镜」节点（code 是 01、01.2 这种）依次对到短剧镜头。
 * 「〈待补分支〉」这类 code 带 - 的分支节点不参与——它们是同一关的岔口，不该吃掉一整镜。
 */
export async function autoLink(game, project, opts = {}) {
  const story = await ensureStory(game);
  const overwrite = Boolean(opts.overwrite);
  const shots = [];
  (project.chapters || []).forEach((chapter, chapterIndex) => {
    (chapter.shots || []).forEach((shot, shotIndex) => {
      shots.push({ chapter, shot, chapterIndex, shotIndex });
    });
  });
  const targets = story.nodes
    .filter((node) => node.kind !== "ending" && /^\d+(\.\d+)?$/.test(String(node.code || "")))
    .sort((a, b) => codeRank(a.code).localeCompare(codeRank(b.code)));
  let linked = 0;
  for (let i = 0; i < targets.length && i < shots.length; i += 1) {
    const node = targets[i];
    if (!overwrite && (node.link?.shotId || node.media?.shotId)) continue;
    const { chapter, shot, chapterIndex, shotIndex } = shots[i];
    node.link = {
      projectId: project.id,
      projectTitle: project.title || "",
      chapterId: chapter.id || "",
      shotId: shot.id,
      label: SHOT_LABEL(chapter, shot, chapterIndex, shotIndex)
    };
    node.media = { ...(node.media || {}), shotId: shot.id, chapterId: chapter.id || "", sourceProjectId: project.id };
    linked += 1;
  }
  const saved = await saveStory(game, story);
  return { story: saved, linked, nodes: targets.length, shots: shots.length };
}

/** 从绑定镜头把图 / 片拉进作品（what: image | video | both） */
export async function pullFromShots(game, opts = {}) {
  const what = ["image", "video", "both"].includes(opts.what) ? opts.what : "both";
  const onlyNodeId = String(opts.nodeId || "");
  const overwrite = opts.overwrite !== false;
  const story = await ensureStory(game);
  const projects = new Map();
  const pulled = [];
  const missing = [];
  for (const node of story.nodes) {
    if (node.kind === "ending") continue;
    if (onlyNodeId && node.id !== onlyNodeId) continue;
    const projectId = node.link?.projectId || node.media?.sourceProjectId;
    const shotId = node.link?.shotId || node.media?.shotId;
    if (!projectId || !shotId) {
      if (onlyNodeId) throw store.httpError(400, "这个节点还没绑短剧镜头");
      continue;
    }
    if (!projects.has(projectId)) {
      try {
        projects.set(projectId, await store.loadProject(projectId));
      } catch {
        projects.set(projectId, null);
      }
    }
    const project = projects.get(projectId);
    if (!project) {
      missing.push({ code: node.code, title: node.title, why: "短剧项目找不到了" });
      continue;
    }
    const found = store.findShot(project, shotId);
    if (!found) {
      missing.push({ code: node.code, title: node.title, why: "镜头已不在这个项目里" });
      continue;
    }
    const stem = `${node.code || "节点"}-${node.title || "画面"}`.slice(0, 30);
    const got = [];
    if (what === "image" || what === "both") {
      const hasImage = node.media?.kind === "image" || Boolean(node.media?.posterRel);
      if (overwrite || !hasImage) {
        const img = await imageFromShot(project, found.shot);
        if (img) {
          try {
            const rel = await copyIntoGame(game, img.abs, `${stem}-分镜图`);
            if (rel) {
              if (node.media?.kind === "video" && node.media?.rel) node.media.posterRel = rel;
              else node.media = { ...(node.media || {}), kind: "image", rel, posterRel: "", audioRel: "", durationMs: 3000 };
              got.push(`图（${img.from}）`);
            }
          } finally {
            if (img.tmp) fsp.rm(img.tmp, { force: true }).catch(() => {});
          }
        }
      }
    }
    if (what === "video" || what === "both") {
      const pick = pickShotMedia(found.shot, "auto");
      if (pick) {
        if (overwrite || node.media?.kind !== "video" || !node.media?.rel) {
          const abs = store.mediaAbsPath(project.id, pick.ref.rel);
          if (fs.existsSync(abs)) {
            const rel = await copyIntoGame(game, abs, `${stem}`);
            if (rel) {
              const seconds = await probeDuration(mediaAbs(game.id, rel)).catch(() => 0);
              node.media = {
                ...(node.media || {}),
                kind: "video",
                rel,
                audioRel: "",
                durationMs: Math.round((seconds || 3) * 1000),
                shotId,
                chapterId: found.chapter.id || "",
                sourceProjectId: project.id,
                source: pick.source
              };
              got.push(`片（${pick.source}）`);
            }
          }
        }
      } else {
        missing.push({ code: node.code, title: node.title, why: "短剧那边还没出片" });
      }
    }
    if (got.length) pulled.push({ code: node.code, title: node.title, got });
  }
  const saved = await saveStory(game, story);
  return { story: saved, pulled, missing };
}

/** 生产清单：每个节点还缺什么 */
export async function productionList(game) {
  const story = await ensureStory(game);
  const rows = story.nodes
    .filter((node) => node.kind !== "ending")
    .sort((a, b) => String(a.code).localeCompare(String(b.code)))
    .map((node) => ({
      nodeId: node.id,
      code: node.code,
      title: node.title,
      kind: node.kind,
      linked: Boolean(node.link?.shotId || node.media?.shotId),
      shotLabel: node.link?.label || "",
      projectId: node.link?.projectId || node.media?.sourceProjectId || "",
      hasImage: node.media?.kind === "image" ? Boolean(node.media.rel) : Boolean(node.media?.posterRel),
      hasVideo: node.media?.kind === "video" && Boolean(node.media?.rel),
      hasPrompt: Boolean(String(node.prompt || "").trim())
    }));
  const totals = {
    nodes: rows.length,
    linked: rows.filter((row) => row.linked).length,
    image: rows.filter((row) => row.hasImage).length,
    video: rows.filter((row) => row.hasVideo).length,
    prompt: rows.filter((row) => row.hasPrompt).length
  };
  return { rows, totals };
}

/* ---------------- 作品分镜台：按播放顺序把所有镜头列成一条生产线 ---------------- */

/**
 * 分镜台 = 这部作品的镜头表：一镜 = 一个剧情节点（多场景就是一个关卡挂了几条节点）。
 * 排序按播放顺序（从起点顺着默认出口走，剩下的支线按 code 补在后面），和短剧分镜台一个生产逻辑：
 * 每行有提示词、参考图、定帧、片、玩法、绑了哪条短剧镜头，出图 / 出片 / 换参考图都在这一行里做完。
 */
export async function shotBoard(game) {
  const story = await ensureStory(game);
  const nodes = mainlineNodes(story);
  const assets = await listAssets(game);
  const refName = (rel) => String(rel || "").split("\\").join("/").split("/").pop() || rel;

  const rows = [];
  let order = 0;
  for (const node of nodes) {
    order += 1;
    const media = node.media || {};
    const imageRel = media.kind === "image" ? media.rel || "" : media.posterRel || "";
    const videoRel = media.kind === "video" ? media.rel || "" : "";
    const refs = (node.promptRefs || []).map((rel) => {
      const hit = assets.find((asset) => asset.coverRel === rel || (asset.variants || []).some((variant) => variant.rel === rel));
      return {
        rel,
        url: toMediaUrl(game.id, rel),
        name: hit ? hit.name : refName(rel),
        type: hit ? hit.type : "",
        assetName: hit ? hit.name : ""
      };
    });
    rows.push({
      order,
      nodeId: node.id,
      code: node.code,
      title: node.title,
      kind: node.kind,
      stage: String(node.code || "").split("-")[0].split(".")[0],
      isStart: node.id === story.startNodeId,
      prompt: node.prompt || "",
      note: (node.note || "").replace(/\s+/g, " ").trim().slice(0, 240),
      dialogue: (node.dialogue || "").replace(/\s+/g, " ").trim().slice(0, 160),
      gameplay: (node.gameplay || "").replace(/\s+/g, " ").trim().slice(0, 200),
      refs,
      image: imageRel ? { rel: imageRel, url: toMediaUrl(game.id, imageRel) } : null,
      video: videoRel ? { rel: videoRel, url: toMediaUrl(game.id, videoRel), durationMs: media.durationMs || 0 } : null,
      mediaKind: media.kind || "none",
      dialogueSeconds: Math.round((media.durationMs || 0) / 100) / 10,
      choices: node.choices.length,
      choiceLabels: node.choices.map((choice) => choice.label).slice(0, 4),
      nextTitle: (story.nodes.find((item) => item.id === (node.next || node.choices[0]?.targetNodeId)) || {}).title || "",
      linked: Boolean(node.link?.shotId || media.shotId),
      shotLabel: node.link?.label || "",
      projectId: node.link?.projectId || media.sourceProjectId || ""
    });
  }
  const film = rows.filter((row) => row.kind !== "ending");
  const totals = {
    nodes: film.length,
    stages: new Set(film.map((row) => row.stage)).size,
    image: film.filter((row) => Boolean(row.image)).length,
    video: film.filter((row) => Boolean(row.video)).length,
    prompt: film.filter((row) => Boolean(String(row.prompt || "").trim())).length,
    refs: film.filter((row) => row.refs.length > 0).length,
    linked: film.filter((row) => row.linked).length,
    endings: rows.length - film.length
  };
  return { rows, totals, aspect: story.aspect, assets: assets.length, withImage: assets.filter((asset) => asset.coverRel).length };
}

/** 分镜台上直接改这一镜的提示词 / 标题 / 台词 / 参考图（不动别的节点） */
export async function patchNodeFields(game, nid, patch = {}) {
  const story = await ensureStory(game);
  const node = story.nodes.find((item) => item.id === nid);
  if (!node) throw store.httpError(404, "作品里没有这个节点");
  if (patch.prompt !== undefined) node.prompt = String(patch.prompt || "").trim();
  if (patch.title !== undefined) node.title = String(patch.title || "").trim().slice(0, 120);
  if (patch.dialogue !== undefined) node.dialogue = String(patch.dialogue || "");
  if (Array.isArray(patch.promptRefs)) {
    const seen = new Set();
    node.promptRefs = patch.promptRefs
      .map((rel) => String(rel || "").split("\\").join("/"))
      .filter((rel) => {
        if (!rel || seen.has(rel)) return false;
        try {
          if (!fs.existsSync(mediaAbs(game.id, rel))) return false;
        } catch {
          return false;
        }
        seen.add(rel);
        return true;
      })
      .slice(0, 8);
  }
  const saved = await saveStory(game, story);
  return { story: saved, node: saved.nodes.find((item) => item.id === nid) };
}

/**
 * 按素材库配参考图：节点提示词 / 画面描述 / 标题里提到的角色、场景、道具，只要素材库里有带图的，
 * 就把那张图塞进这个节点的参考图清单。只加不删（overwrite 时才替换）。
 */
export async function autofillRefs(game, opts = {}) {
  const story = await ensureStory(game);
  const assets = (await listAssets(game)).filter((asset) => asset.coverRel);
  if (!assets.length) return { filled: 0, nodes: [], note: "素材库里还没有出过图的素材，先去素材管理出图" };
  const overwrite = Boolean(opts.overwrite);
  const filled = [];
  for (const node of story.nodes) {
    if (node.kind === "ending") continue;
    const text = [node.prompt, node.note, node.title, node.dialogue, node.gameplay || ""].join(" ");
    if (!text.trim()) continue;
    const hits = assets.filter((asset) => asset.name && asset.name.length >= 2 && text.includes(asset.name)).slice(0, 4);
    if (!hits.length) continue;
    const refs = hits.map((asset) => asset.coverRel);
    const current = Array.isArray(node.promptRefs) ? node.promptRefs : [];
    const next = overwrite ? refs : Array.from(new Set([...current, ...refs]));
    if (next.length === current.length && next.every((rel, index) => rel === current[index])) continue;
    node.promptRefs = next.slice(0, 8);
    filled.push({ nodeId: node.id, code: node.code, title: node.title, assets: hits.map((asset) => asset.name) });
  }
  if (!filled.length) return { filled: 0, nodes: [], note: "没有节点提到素材库里的名字，没配到" };
  const saved = await saveStory(game, story);
  return { filled: filled.length, nodes: filled, story: saved };
}

/**
 * 从分镜台选一镜的画面搬过来：把源节点现在的图 / 片复制成这一关的画面。
 * 互动影游里同一个场景常在几条支线上复用，出一遍、挑一镜，比重复生成省事。
 */
export async function useNodeMedia(game, story, node, fromNodeId) {
  const src = story.nodes.find((item) => item.id === fromNodeId);
  if (!src) throw store.httpError(404, "分镜台里没有这条镜头");
  if (src.id === node.id) throw store.httpError(400, "选的还是这一镜自己");
  const srcMedia = src.media || {};
  const stem = `${node.code || "节点"}-${node.title || "画面"}`.slice(0, 30);
  const posterRel = srcMedia.kind === "image" ? srcMedia.rel : srcMedia.posterRel;
  if (!posterRel && !(srcMedia.kind === "video" && srcMedia.rel)) {
    throw store.httpError(400, `「${src.code}」还没出图也没出片，先在那条镜头上出`);
  }
  let poster = "";
  if (posterRel && fs.existsSync(mediaAbs(game.id, posterRel))) {
    poster = await copyIntoGame(game, mediaAbs(game.id, posterRel), `${stem}-选图`);
  }
  if (srcMedia.kind === "video" && srcMedia.rel) {
    const abs = mediaAbs(game.id, srcMedia.rel);
    if (!fs.existsSync(abs)) throw store.httpError(400, `「${src.code}」的片找不到了`);
    const rel = await copyIntoGame(game, abs, `${stem}-选片`);
    const seconds = await probeDuration(mediaAbs(game.id, rel)).catch(() => 0);
    node.media = {
      ...(node.media || {}),
      kind: "video",
      rel,
      posterRel: poster,
      audioRel: "",
      durationMs: Math.round((seconds || (srcMedia.durationMs || 3000) / 1000) * 1000),
      source: "copy"
    };
    return { node, from: src.code, got: poster ? "片 + 首帧图" : "片" };
  }
  node.media = { ...(node.media || {}), kind: "image", rel: poster, posterRel: "", audioRel: "", durationMs: 0, source: "copy" };
  return { node, from: src.code, got: "图" };
}

/**
 * 一键串联：按顺序把关卡节点绑到短剧镜头，再把图 / 片全取进作品。
 * 跑完这部作品就能直接试玩（缺的镜头在 missing 里列出来）。
 */export async function wireUp(game, project, opts = {}) {
  const overwrite = Boolean(opts.overwrite);
  const link = await autoLink(game, project, { overwrite });
  const pull = await pullFromShots(game, { what: "both", overwrite: overwrite || opts.pullOverwrite !== false });
  return {
    linked: link.linked,
    nodes: link.nodes,
    shots: link.shots,
    pulled: pull.pulled,
    missing: pull.missing,
    story: pull.story
  };
}

/* ---------------- 作品素材库：角色 / 场景 / 道具（图 + 提示词 + 出图） ---------------- */

/**
 * 一件作品的素材库 = data/interactive/<gid>/assets.json
 * 和短剧项目的资产库一个口径：每条资产有类型、名字、描述、提示词、若干变体（出图 / 上传）。
 * 图落在 media/assets/<assetId>/ 下，播放器、参考图、导出包都按普通素材引用。
 */
const ASSET_TYPES = ["character", "scene", "prop"];
const ASSET_TYPE_LABEL = { character: "角色", scene: "场景", prop: "道具" };

export function assetsFile(id) {
  return path.join(gameDir(id), "assets.json");
}

function cleanAssetVariant(raw) {
  const rel = String(raw?.rel || "").split("\\").join("/");
  if (!rel) return null;
  return {
    id: String(raw?.id || ""),
    label: String(raw?.label || ""),
    rel,
    url: toMediaUrl(raw?.gameId || "", rel),
    source: ["gen", "upload", "shot", "copy"].includes(String(raw?.source)) ? String(raw.source) : "gen",
    prompt: String(raw?.prompt || ""),
    createdAt: String(raw?.createdAt || "")
  };
}

function cleanAsset(raw, gid) {
  if (!raw || !raw.id) return null;
  const type = ASSET_TYPES.includes(String(raw.type)) ? String(raw.type) : "character";
  const variants = (Array.isArray(raw.variants) ? raw.variants : [])
    .map((item) => cleanAssetVariant({ ...item, gameId: gid }))
    .filter(Boolean);
  const coverRel = variants.some((item) => item.rel === raw.coverRel) ? String(raw.coverRel) : variants.slice(-1)[0]?.rel || "";
  return {
    id: String(raw.id),
    type,
    name: String(raw.name || "未命名"),
    desc: String(raw.desc || ""),
    prompt: String(raw.prompt || ""),
    aspect: ASPECTS.includes(String(raw.aspect)) ? String(raw.aspect) : type === "character" ? "9:16" : type === "prop" ? "1:1" : "16:9",
    tags: (Array.isArray(raw.tags) ? raw.tags : []).map(String).filter(Boolean).slice(0, 8),
    coverRel,
    variants,
    createdAt: String(raw.createdAt || ""),
    updatedAt: String(raw.updatedAt || "")
  };
}

export async function listAssets(game) {
  const raw = await store.readJson(assetsFile(game.id), null);
  const list = (Array.isArray(raw?.assets) ? raw.assets : []).map((item) => cleanAsset(item, game.id)).filter(Boolean);
  // 老数据里没存 URL，这里补一次（前端直接用）
  for (const asset of list) {
    asset.variants = asset.variants.map((item) => ({ ...item, url: toMediaUrl(game.id, item.rel) }));
    asset.coverUrl = asset.coverRel ? toMediaUrl(game.id, asset.coverRel) : "";
  }
  return list;
}

async function saveAssets(game, list) {
  await fsp.mkdir(gameDir(game.id), { recursive: true });
  await store.writeJson(assetsFile(game.id), { version: 1, assets: list, updatedAt: nowIso() });
  return list;
}

const assetMediaDir = (game, aid) => path.join(mediaDir(game.id), "assets", String(aid));

/** 素材库统计：三类各有几条、几条已经有图 */
export function assetTotals(assets) {
  const list = Array.isArray(assets) ? assets : [];
  const stat = (type) => {
    const rows = list.filter((asset) => asset.type === type);
    return { total: rows.length, withImage: rows.filter((asset) => asset.coverRel || (asset.variants || []).length).length };
  };
  return {
    total: list.length,
    withImage: list.filter((asset) => asset.coverRel || (asset.variants || []).length).length,
    images: list.reduce((sum, asset) => sum + (asset.variants || []).length, 0),
    character: stat("character"),
    scene: stat("scene"),
    prop: stat("prop")
  };
}

/** 把一个绝对路径的图拷进素材库，返回作品内相对路径 */
async function putAssetFile(game, aid, absSource, ext) {
  const dir = assetMediaDir(game, aid);
  await fsp.mkdir(dir, { recursive: true });
  const id = store.newId("av");
  const suffix = (ext || path.extname(absSource) || ".png").toLowerCase();
  const file = `${id}${suffix}`;
  await fsp.copyFile(absSource, path.join(dir, file));
  return { id, rel: `assets/${aid}/${file}` };
}

export async function createAsset(game, input = {}) {
  const name = String(input.name || "").trim();
  if (!name) throw store.httpError(400, "素材得有个名字");
  const type = ASSET_TYPES.includes(String(input.type)) ? String(input.type) : "character";
  const list = await listAssets(game);
  const dup = list.find((item) => item.type === type && item.name === name);
  if (dup) return { asset: dup, created: false, assets: list };
  const asset = {
    id: store.newId("ga"),
    type,
    name,
    desc: String(input.desc || ""),
    prompt: String(input.prompt || ""),    aspect: ASPECTS.includes(String(input.aspect)) ? String(input.aspect) : type === "character" ? "3:2" : type === "prop" ? "1:1" : "16:9",
    tags: [],
    coverRel: "",
    variants: [],
    createdAt: nowIso(),
    updatedAt: nowIso()
  };
  if (asset.type === "character") { asset.prompt = ensureCharacterCard(asset.prompt); asset.aspect = "3:2"; }
  list.push(asset);
  await saveAssets(game, list);
  const fresh = await listAssets(game);
  return { asset: fresh.find((item) => item.id === asset.id) || asset, created: true, assets: fresh };
}

export async function updateAsset(game, aid, patch = {}) {
  const list = await listAssets(game);
  const asset = list.find((item) => item.id === aid);
  if (!asset) throw store.httpError(404, "素材不存在");
  if (patch.name !== undefined) asset.name = String(patch.name || asset.name).trim() || asset.name;
  if (patch.desc !== undefined) asset.desc = String(patch.desc || "");
  if (patch.prompt !== undefined) asset.prompt = String(patch.prompt || "");
  if (patch.type !== undefined && ASSET_TYPES.includes(String(patch.type))) asset.type = String(patch.type);
  if (asset.type === "character") { asset.prompt = ensureCharacterCard(asset.prompt); asset.aspect = "3:2"; }
  if (patch.aspect !== undefined && ASPECTS.includes(String(patch.aspect))) asset.aspect = String(patch.aspect);
  if (patch.coverRel !== undefined) asset.coverRel = String(patch.coverRel || "");
  if (patch.tags !== undefined) asset.tags = (Array.isArray(patch.tags) ? patch.tags : []).map(String).filter(Boolean).slice(0, 8);
  asset.updatedAt = nowIso();
  await saveAssets(game, list);
  const fresh = await listAssets(game);
  return { asset: fresh.find((item) => item.id === aid), assets: fresh };
}

export async function deleteAsset(game, aid) {
  const list = await listAssets(game);
  const asset = list.find((item) => item.id === aid);
  if (!asset) throw store.httpError(404, "素材不存在");
  await saveAssets(
    game,
    list.filter((item) => item.id !== aid)
  );
  await fsp.rm(assetMediaDir(game, aid), { recursive: true, force: true }).catch(() => {});
  return { removed: aid, assets: await listAssets(game) };
}

/** 给素材出一张图：默认用它的提示词，参考图可以从作品素材 / 该素材已有的图里挑 */
export async function generateAssetImage(game, aid, opts = {}) {
  const list = await listAssets(game);
  const asset = list.find((item) => item.id === aid);
  if (!asset) throw store.httpError(404, "素材不存在");
  const prompt = String(opts.prompt ?? asset.prompt ?? "").trim();
  if (!prompt) throw store.httpError(400, "这条素材还没写提示词：先写一段它长什么样");
  const finalPrompt = asset.type === "character" ? ensureCharacterCard(prompt) : prompt;
  const aspect = asset.type === "character" ? "3:2" : ASPECTS.includes(String(opts.aspect)) ? String(opts.aspect) : asset.aspect || "1:1";
  const refs = (Array.isArray(opts.refs) ? opts.refs : [])
    .map((rel) => {
      try {
        return mediaAbs(game.id, String(rel));
      } catch {
        return "";
      }
    })
    .filter((abs) => abs && fs.existsSync(abs));
  const started = Date.now();
  await tela.ensureServe();
  const img = await gen.image({
    prompt: finalPrompt,
    aspect,
    negative: String(opts.negative || ""),
    refs,
    seed: Number.isFinite(Number(opts.seed)) ? Number(opts.seed) : undefined
  });
  const saved = await putAssetFile(game, aid, img.abs, ".png");
  const fresh = await listAssets(game);
  const target = fresh.find((item) => item.id === aid);
  target.variants.push({
    id: saved.id,
    label: `${ASSET_TYPE_LABEL[target.type] || "图"}-${target.variants.length + 1}`,
    rel: saved.rel,
    url: toMediaUrl(game.id, saved.rel),
    source: "gen",
    prompt,
    createdAt: nowIso()
  });
  target.coverRel = saved.rel;
  target.updatedAt = nowIso();
  await saveAssets(game, fresh);
  return {
    asset: (await listAssets(game)).find((item) => item.id === aid),
    variant: { rel: saved.rel, url: toMediaUrl(game.id, saved.rel) },
    aspect,
    seconds: Math.round((Date.now() - started) / 100) / 10,
    assets: await listAssets(game),
    files: await listMedia(game)
  };
}

/** 上传一张图进素材库 */
export async function uploadAssetImage(game, aid, file, label) {
  const list = await listAssets(game);
  const target = list.find((item) => item.id === aid);
  if (!target) throw store.httpError(404, "素材不存在");
  if (!file?.buffer?.length) throw store.httpError(400, "没收到文件");
  const ext = path.extname(uploadName(file) || "") || ".png";
  const tmp = path.join(os.tmpdir(), `h3-asset-${Date.now()}${ext}`);
  await fsp.writeFile(tmp, file.buffer);
  try {
    const saved = await putAssetFile(game, aid, tmp, ext);
    target.variants.push({
      id: saved.id,
      label: String(label || uploadName(file) || "上传").slice(0, 40),
      rel: saved.rel,
      url: toMediaUrl(game.id, saved.rel),
      source: "upload",
      prompt: "",
      createdAt: nowIso()
    });
    target.coverRel = saved.rel;
    target.updatedAt = nowIso();
    await saveAssets(game, list);
  } finally {
    fsp.rm(tmp, { force: true }).catch(() => {});
  }
  return { asset: (await listAssets(game)).find((item) => item.id === aid), assets: await listAssets(game), files: await listMedia(game) };
}

/* ---- 智能整理：从作品剧情里认出这部戏要用的角色 / 场景 / 道具，并写成一手的出图提示词 ---- */

function compress(text, max) {
  return String(text || "").replace(/\s+/g, " ").trim().slice(0, max);
}

function storyDigest(story) {
  const nodes = story.nodes.filter((node) => node.kind !== "ending");
  const lines = nodes.slice(0, 80).map((node) => {
    const bits = [`${node.code} ${node.title}`];
    if (node.speaker) bits.push(`说话人:${node.speaker}`);
    if (node.dialogue) bits.push(`台词:${compress(node.dialogue, 60)}`);
    if (node.note) bits.push(`画面:${compress(node.note, 130)}`);
    if (node.prompt) bits.push(`分镜提示词:${compress(node.prompt, 150)}`);
    if (node.gameplay) bits.push(`玩法:${compress(node.gameplay, 60)}`);
    return bits.join("｜");
  });
  const items = (story.items || []).map((item) => item.name).filter(Boolean);
  const characters = [...new Set(nodes.map((node) => node.speaker).filter(Boolean))];
  return { text: lines.join("\n"), items, characters };
}

const CHAR_PROMPT_TAIL = "头肩大特写（头顶到锁骨），纯浅灰无缝背景，正面平视看镜头，右后侧边缘光，竖版 9:16，写实质感，无字幕";

/** 角色卡出图口径：直接出「横向三联三视图」，右格才是头肩特写。任何写入/出图都补回这段。 */
const CHAR_THREE_VIEW = "横向三联角色三视图（横版 3:2，一行三格、三格等宽并排，格间 1 像素浅灰细线分隔）：左格 正面无头身体——领口以上全部留空，不画头、脸、头发、脖子，从衣领到鞋底，双臂自然下垂；中格 严格 180° 背面无头身体——同样领口以上留空，只有肩背、后腰、双腿与鞋；右格 正面头肩特写（不是大脸特写）——取景头顶到锁骨，整颗头、双耳、下巴全在格内，头顶留约 6% 背景，脸宽约占本格六成，正视镜头、双眼平视、表情自然不笑。三格同一人、同一套服装与配饰、同一柔和棚拍光、平视机位，肤色体型服装版型完全一致。整图纯浅灰无缝背景（#d9d9d9），无文字、无编号、无标题、无水印、无辅助线。";

/** 把任意角色描述整理成「三视图」口径的完整提示词（可重复调用，不会叠加） */
export function ensureCharacterCard(prompt) {
  let text = String(prompt || "").trim();
  // 去掉以前落在尾部的旧口径（头肩大特写 / 全身 / 半身 等）
  text = text
    .replace(/[，,、]?\s*横向三联角色三视图[\s\S]*$/g, "")
    .replace(/[，,、]?\s*(?:头肩大特写|大头照|头肩特写|半身)[^。]*?无字幕\s*$/g, "")
    .replace(/[，,、\s]+$/, "")
    .trim();
  text = text.replace(/^人物[:：]\s*/, "");
  return `${CHAR_THREE_VIEW}${text ? `人物：${text}。` : ""}不要换人、不要美化、不要改服装颜色与版型。`;
}

/** 兼容旧调用名 */
export function ensureCharacterTail(prompt) {
  return ensureCharacterCard(prompt);
}

function heuristicAssets(story) {
  const { text, items, characters } = storyDigest(story);
  const out = [];
  for (const name of characters.slice(0, 12)) {
    const hit = text.split("\n").filter((line) => line.includes(name));
    out.push({ type: "character", name, desc: compress(hit.join(" ").replace(/[｜]/g, " "), 160), prompt: `${name}，角色定妆照。${compress(hit.join(" "), 200)}。${CHAR_PROMPT_TAIL}`, refs: [] });
  }
  const scenes = new Set();
  for (const node of story.nodes) {
    if (node.kind === "ending") continue;
    if (!/^\d+(\.\d+)?$/.test(String(node.code || ""))) continue;
    const title = String(node.title || "").replace(/^关卡\s*\d+\s*[·:：]\s*/, "").trim();
    if (!title || scenes.has(title)) continue;
    scenes.add(title);
    out.push({ type: "scene", name: title, desc: compress(node.note || node.prompt || "", 160), prompt: `场景概念图：${title}。${compress(node.note || node.prompt || "", 220)}。${story.aspect || "16:9"} 画幅，电影感构图，无字幕`, refs: [node.code] });
  }
  const props = new Set(items);
  for (const match of compress(text, 100000).matchAll(/[「“"]([^」”"]{2,8})[」”"]/g)) {
    if (props.size >= 14) break;
    props.add(match[1]);
  }
  for (const name of props) {
    if (!name) continue;
    const hit = text.split("\n").filter((line) => line.includes(name));
    out.push({ type: "prop", name, desc: compress(hit.join(" "), 160), prompt: `道具特写：${name}。${compress(hit.join(" "), 200)}。单件展示，干净背景，柔和顶光，材质细节清晰，1:1`, refs: [] });
  }
  return out;
}

const SUGGEST_SYSTEM = (aspect) => `你是短剧 / 互动影游的美术指导。读用户给的这部互动影游的分镜与玩法，整理出画面制作要用的全部素材：角色、场景、道具，并给每条写一份能直接投给出图模型的中文提示词。
只输出一个 JSON 对象，形如 {"assets":[{"type":"character|scene|prop","name":"","desc":"","prompt":"","refs":["01"]}]}
规则：
1. 角色：按人 / 拟人主体列，名字用剧本里的称呼（不要写「男主」「女主」这种泛称）；desc 写清年龄、面貌、身形、发型、服装、标志物。prompt 固定收尾口径：「${CHAR_PROMPT_TAIL}」。
2. 场景：按空间列，一个地点一条；prompt 写清机位、时间、光线、氛围、材质陈设，画幅 ${aspect}，不要出现人物正脸特写。
3. 道具：只列剧情里被反复用到或被特写的东西（证物、手机、纹身机这类）；prompt 写单件展示、干净背景、材质细节。
4. 同名的只出一次；每类最多 12 条；refs 填这条素材主要出自哪几关的编号（如 ["01","02"]），没有就空数组。
5. 只输出 JSON，不要解释、不要 markdown 代码块。`;

/** 从作品剧情整理素材清单（先用直连模型，没 key / 失败就退回规则抽取） */
export async function suggestAssets(game, story, opts = {}) {
  const aspect = story.aspect || game.aspect || "16:9";
  const existing = await listAssets(game);
  const digest = storyDigest(story);
  const wantLlm = opts.useLlm !== false;
  let items = null;
  let by = "rule";
  let note = "";
  if (wantLlm) {
    try {
      const reply = await llm.chat({
        system: SUGGEST_SYSTEM(aspect),
        user: `作品名：${story.title}\n画幅：${aspect}\n\n分镜与玩法（每行一关）：\n${digest.text}\n\n道具清单：${digest.items.join("、") || "（没写）"}\n说话人：${digest.characters.join("、") || "（没写）"}`,
        temperature: 0.3,
        maxTokens: 4000
      });
      const jsonText = reply.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
      const start = jsonText.indexOf("{");
      const end = jsonText.lastIndexOf("}");
      const parsed = JSON.parse(jsonText.slice(start, end + 1));
      const list = Array.isArray(parsed?.assets) ? parsed.assets : [];
      if (list.length) {
        items = list
          .filter((item) => item && item.name)
          .map((item) => ({
            type: ASSET_TYPES.includes(String(item.type)) ? String(item.type) : "character",
            name: String(item.name).trim().slice(0, 30),
            desc: compress(item.desc, 300),
            prompt: String(item.prompt || "").trim(),
            refs: (Array.isArray(item.refs) ? item.refs : []).map(String).slice(0, 6)
          }));
        by = "llm";
      }
    } catch (error) {
      note = `直连模型没跑通（${compress(error?.message || error, 120)}），改用规则抽取`;
    }
  }
  if (!items || !items.length) items = heuristicAssets(story);
  const known = new Set(existing.map((asset) => `${asset.type}:${asset.name}`));
  const fresh = items.filter((item) => !known.has(`${item.type}:${item.name}`));
  return {
    by,
    note,
    aspect,
    existing: existing.length,
    assets: items.map((item) => ({ ...item, exists: known.has(`${item.type}:${item.name}`) })),
    fresh: fresh.length,
    counts: {
      character: items.filter((item) => item.type === "character").length,
      scene: items.filter((item) => item.type === "scene").length,
      prop: items.filter((item) => item.type === "prop").length
    }
  };
}

/** 把整理出来的清单落成素材（同名同类型跳过） */
export async function applyAssets(game, items) {
  const list = await listAssets(game);
  let created = 0;
  let skipped = 0;
  for (const item of Array.isArray(items) ? items.slice(0, 60) : []) {
    const name = String(item?.name || "").trim();
    if (!name) continue;
    const type = ASSET_TYPES.includes(String(item.type)) ? String(item.type) : "character";
    if (list.some((asset) => asset.type === type && asset.name === name)) {
      skipped += 1;
      continue;
    }
    list.push({
      id: store.newId("ga"),
      type,
      name,
      desc: String(item.desc || ""),
      prompt: String(item.prompt || ""),
      aspect: ASSET_TYPES.includes(type) ? (type === "character" ? "9:16" : type === "prop" ? "1:1" : "16:9") : "16:9",
      tags: (Array.isArray(item.refs) ? item.refs : []).map(String).slice(0, 6),
      coverRel: "",
      variants: [],
      createdAt: nowIso(),
      updatedAt: nowIso()
    });
    created += 1;
  }
  await saveAssets(game, list);
  return { created, skipped, assets: await listAssets(game) };
}

/* ---------------- 作品的「生产项目」（素材库 / 分镜编辑台走短剧那套） ---------------- */

/** 同一部作品同时被点两下（或开发态 / 安装版同开）时只建一个项目 */
const projectBuilds = new Map();

function gameChapterTitle(title, index) {
  const cleaned = String(title || "").replace(/^\s*关卡\s*\d+\s*[·.、:：-]\s*/, "").trim();
  return cleaned || `第${index}关`;
}

/** 节点属于第几关：关号写在编号（01、01-1、2-3）里；结局节点 / E1 这类归到「结局」 */
function gameNodeStage(node) {
  if (String(node.kind || "") === "ending") return "end";
  const fromCode = /^(\d+)/.exec(String(node.code || ""));
  if (fromCode) return Number(fromCode[1]);
  return "end";
}

/** 从节点 note 里取一行（策划文档里写的是「关卡玩法：…」「钩子：…」） */
function gameNoteField(note, label) {
  const re = new RegExp(`${label}\\s*[：:]\\s*([^\\n]+)`);
  const hit = re.exec(String(note || ""));
  return hit ? hit[1].trim() : "";
}

function gameAspectLead(aspect) {
  const value = String(aspect || "");
  if (value.startsWith("9:16")) return `电影感竖屏 ${value}，`;
  if (value.startsWith("1:1")) return `电影感方画幅 1:1，`;
  return `电影感横屏 ${value || "16:9"}，`;
}

/** 这一镜的「动作」：短台词优先，长台词（比如结局判定那种一串）换成标题 */
function gameNodeAction(node) {
  const dialogue = String(node.dialogue || "").trim();
  const titleText = String(node.title || "")
    .replace(/^关卡\s*\d+\s*[·.、:：-]\s*/, "")
    .replace(/^〈待补分支〉/, "")
    .replace(/^结局判定\s*[·.、:：-]\s*/, "")
    .trim();
  if (dialogue && dialogue.length <= 24 && !/[｜|]/.test(dialogue) && !/[：:]/.test(dialogue)) return dialogue;
  return titleText;
}

/** 作品里最后一个关（数字关号最大那个）的主镜提示词：结局类镜头拿它当画面基调 */
function gameLastStageBase(story) {
  const nodes = story.nodes || [];
  let best = null;
  for (const node of nodes) {
    const stage = gameNodeStage(node);
    if (typeof stage !== "number") continue;
    if (String(node.code || "").includes("-") || String(node.kind || "") === "ending") continue;
    if (!best || stage > best.stage) best = { stage, node };
  }
  return String(best?.node?.prompt || "").trim();
}

/**
 * 这一镜该填什么分镜提示词。
 *
 * 影游的一条支线 = 同一关里的另一种走法，画面基调跟这一关的主镜一致，
 * 所以支线没有自己的提示词时，继承本关主镜的词 + 补上这一镜特有的动作（台词 / 分支名），
 * 而不是留空。主镜自己也没有词时，用策划文档里的钩子 + 玩法拼一个能出图的底稿。
 */
export function shotPromptForNode(story, node) {
  const own = String(node.prompt || node.visual || "").trim();
  if (own) return own;
  const stage = gameNodeStage(node);
  const nodes = story.nodes || [];
  const main = nodes.find(
    (item) =>
      String(item.id) !== String(node.id) &&
      gameNodeStage(item) === stage &&
      !String(item.code || "").includes("-") &&
      String(item.kind || "") !== "ending"
  );
  const action = gameNodeAction(node);
  const base = String(main?.prompt || "").trim();
  const kind = String(node.kind || "");

  if (kind === "ending") {
    const tail = gameLastStageBase(story) || gameAspectLead(story.aspect).replace(/[，,]$/, "");
    return `${tail} 结局：${action || "收束"}，情绪落定，留白收尾，无字幕。`;
  }
  if (stage === "end") {
    /* 结局判定 / 分流这类过场：画面停在关键物件上，不新增人物动作 */
    const tail = gameLastStageBase(story) || gameAspectLead(story.aspect).replace(/[，,]$/, "");
    return `${tail} 过场：${action || "结局分流"}，定格在关键证物上，静一息再切，无字幕。`;
  }
  if (base) {
    return `${base} 本镜：${action || "同一场景里的另一条走法"}。`;
  }
  const hook = gameNoteField(node.note, "钩子") || gameNoteField(main?.note, "钩子");
  /* 支线跟本关主镜共用一个场景名，别把「〈待补分支〉」当场景写进提示词 */
  const scene = gameChapterTitle(main?.title || node.title, 1);
  const bits = [gameAspectLead(story.aspect) + scene];
  if (hook) bits.push(hook.replace(/。$/, ""));
  if (action && action !== scene) bits.push(`本镜：${action}`);
  /* 玩法（QTE 几秒内点什么）是交互要求，不是画面内容，不写进提示词 */
  return `${bits.join("，")}，实拍质感，浅景深，胶片颗粒，无字幕。`;
}

/**
 * 项目镜头 ↔ 作品节点 的提示词对账：
 * 镜头里有词就以镜头为准（主人是在分镜编辑台里改的），空着的按上面那条规则补，
 * 补完写回节点，保证「分镜台里看到的就是绑镜头取图用的那一句」。
 */
export function reconcileShotPrompts(story, project) {
  const byId = new Map((story.nodes || []).map((node) => [String(node.id), node]));
  let filled = 0;
  let pulled = 0;
  for (const chapter of project.chapters || []) {
    for (const shot of chapter.shots || []) {
      const node = byId.get(String(shot.id));
      if (!node) continue;
      const shotPrompt = String(shot.prompt || "").trim();
      if (!shotPrompt) {
        shot.prompt = shotPromptForNode(story, node);
        node.prompt = shot.prompt;
        filled += 1;
      } else if (String(node.prompt || "").trim() !== shotPrompt) {
        node.prompt = shotPrompt;
        pulled += 1;
      }
    }
  }
  return { filled, pulled };
}

/**
 * 每部作品有自己的「生产项目」：素材库和分镜编辑台都用短剧那套界面，只是定位到这一个项目。
 * 第一次打开时自动建：关 → 章、节点 → 镜（镜 id 直接沿用节点 id，绑镜头天然一一对应），
 * 作品素材库（角色 / 场景 / 道具）连图一起复制进项目资产目录。
 */
export async function ensureProjectForGame(game) {
  if (game.projectId) {
    try {
      const existed = await store.loadProject(game.projectId);
      if (existed) {
        /* 已有的项目也顺手对一次提示词：空的补上，分镜台里改过的拉回节点 */
        const story = await ensureStory(game);
        const { filled, pulled } = reconcileShotPrompts(story, existed);
        if (filled || pulled) {
          await store.saveProject(existed);
          await saveStory(game, story);
        }
        return { project: existed, created: false };
      }
    } catch {
      /* 项目被删了：重建一个 */
    }
  }
  /* 同一个作品串起来建：连点两下不会建出两个项目 */
  const pending = projectBuilds.get(game.id);
  if (pending) return pending;
  const job = buildProjectForGame(game).finally(() => projectBuilds.delete(game.id));
  projectBuilds.set(game.id, job);
  return job;
}

async function buildProjectForGame(game) {
  const story = await ensureStory(game);
  const project = store.emptyProject({
    title: game.title || "互动影游",
    intro: game.intro || "",
    aspect: game.aspect || "16:9"
  });

  const groups = new Map();
  for (const node of story.nodes || []) {
    const key = String(gameNodeStage(node));
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(node);
  }
  const stageKeys = [...groups.keys()].sort((a, b) => {
    if (a === "end") return 1;
    if (b === "end") return -1;
    return Number(a) - Number(b);
  });
  let chapterNo = 0;
  for (const stage of stageKeys) {
    const nodes = groups.get(stage);
    chapterNo += 1;
    /* 一关的标题取关内主节点（编号就是关号那个，比如 01 / 2），分支节点 01-1 只算镜头 */
    const head =
      nodes.find((node) => !String(node.code || "").includes("-") && Number(node.code) === Number(stage)) ||
      nodes[0];
    const named =
      stage === "end" ? "结局" : `第${chapterNo}关 · ${gameChapterTitle(head?.title, chapterNo)}`;
    project.chapters.push({
      id: `ch_${stage}`,
      title: named,
      script: "",
      shots: nodes.map((node, index) => ({
        id: String(node.id),
        no: index + 1,
        title: String(node.title || `${chapterNo}-${index + 1}`),
        prompt: shotPromptForNode(story, node),
        aspect: story.aspect || project.aspect,
        length: Math.min(15, Math.max(3, Math.round(Number(node.seconds) || 4))),
        firstFrame: null,
        from3d: null,
        preview: null,
        final: null,
        createdAt: String(node.createdAt || nowIso()),
        updatedAt: String(node.updatedAt || nowIso())
      }))
    });
  }

  const assets = await listAssets(game).catch(() => []);
  for (const asset of assets) {
    const dir = path.join(store.projectDir(project.id), String(asset.id));
    await fsp.mkdir(dir, { recursive: true }).catch(() => {});
    const variants = [];
    for (const variant of asset.variants || []) {
      const from = mediaAbs(game.id, variant.rel);
      if (!from) continue;
      const file = path.basename(String(variant.rel));
      const to = path.join(dir, file);
      const ok = await fsp.copyFile(from, to).then(() => true).catch(() => false);
      if (!ok) continue;
      variants.push({
        id: String(variant.id || store.newId("var")),
        label: String(variant.label || ""),
        source: "upload",
        file,
        url: store.toMediaUrl(project.id, to),
        prompt: String(variant.prompt || ""),
        createdAt: String(variant.createdAt || nowIso())
      });
    }
    project.assets.push({
      id: String(asset.id),
      type: ["character", "scene", "prop"].includes(String(asset.type)) ? String(asset.type) : "character",
      name: String(asset.name || "未命名"),
      desc: String(asset.desc || ""),
      tags: (asset.tags || []).map(String).slice(0, 8),
      cover: variants.slice(-1)[0]?.file || "",
      variants,
      prompt: String(asset.prompt || ""),
      createdAt: String(asset.createdAt || nowIso())
    });
  }

  /* 另一个进程（安装版 / 开发态同开时）可能刚建好一个，认它，别建出两份 */
  const fresh = await store.readJson(metaFile(game.id), null).catch(() => null);
  const raced = fresh?.projectId && fresh.projectId !== project.id ? fresh.projectId : "";
  if (raced) {
    const existed = await store.loadProject(raced).catch(() => null);
    if (existed) {
      await fsp.rm(store.projectDir(project.id), { recursive: true, force: true }).catch(() => {});
      return { project: existed, created: false };
    }
  }

  /* 新建的项目：补出来的提示词同时写回节点，两边同一句 */
  reconcileShotPrompts(story, project);
  await store.saveProject(project);

  const shotIndex = new Map();
  for (const chapter of project.chapters) {
    for (const shot of chapter.shots) shotIndex.set(String(shot.id), { chapter, shot });
  }
  for (const node of story.nodes || []) {
    const hit = shotIndex.get(String(node.id));
    if (!hit) continue;
    node.link = {
      projectId: project.id,
      projectTitle: project.title,
      chapterId: hit.chapter.id,
      shotId: hit.shot.id,
      label: `${node.code || ""} ${hit.shot.title}`.trim()
    };
  }
  await saveStory(game, story);
  await saveGameMeta({ ...game, projectId: project.id });
  return { project, created: true };
}

/* ---------------- 播放 / 导出 ---------------- */

export function decorateForPlay(story, game, opts = {}) {
  const base = opts.assetBase || mediaBase(game.id);
  const enc = (rel) => String(rel).split("/").map(encodeURIComponent).join("/");
  const wrap = (rel) => (rel ? (/^https?:|^data:|^\.?\//.test(rel) ? rel : base + enc(rel)) : "");
  const nodes = story.nodes.map((node) => ({
    ...node,
    media: {
      ...node.media,
      src: wrap(node.media.rel),
      poster: wrap(node.media.posterRel),
      audio: wrap(node.media.audioRel)
    }
  }));
  return { ...story, nodes, coverUrl: wrap(story.cover) };
}

function escapeHtml(text) {
  return String(text || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

export async function playerHtml(game) {
  const story = await ensureStory(game);
  const playable = decorateForPlay(story, game);
  const payload = JSON.stringify({
    story: playable,
    config: { mode: "studio", projectTitle: game.title, home: `/api/interactive/games/${game.id}` }
  }).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<title>${escapeHtml(playable.title)} · 互动影游试玩</title>
<link rel="stylesheet" href="/interactive/player.css" />
</head>
<body>
<div id="iv-root"></div>
<script>window.__INTERACTIVE__ = ${payload};</script>
<script src="/interactive/player.js"></script>
</body>
</html>`;
}

export async function exportZip(game, story, res) {
  const copy = new Map();
  const want = new Set();
  for (const node of story.nodes) {
    for (const rel of [node.media?.rel, node.media?.posterRel, node.media?.audioRel]) if (rel) want.add(rel);
  }
  if (story.cover) want.add(story.cover);

  let seq = 0;
  for (const rel of want) {
    let abs;
    try {
      abs = mediaAbs(game.id, rel);
    } catch {
      continue;
    }
    if (!fs.existsSync(abs)) continue;
    seq += 1;
    const ext = path.extname(abs) || "";
    const stem = store.safeName(path.basename(abs, ext), `media${seq}`);
    copy.set(rel, `assets/${String(seq).padStart(3, "0")}-${stem}${ext}`);
  }

  const exported = normalizeStory(
    {
      ...story,
      cover: story.cover && copy.has(story.cover) ? copy.get(story.cover) : "",
      nodes: story.nodes.map((node) => ({
        ...node,
        media: {
          ...node.media,
          rel: node.media?.rel ? copy.get(node.media.rel) || "" : "",
          posterRel: node.media?.posterRel ? copy.get(node.media.posterRel) || "" : "",
          audioRel: node.media?.audioRel ? copy.get(node.media.audioRel) || "" : ""
        }
      }))
    },
    { projectId: game.id }
  );
  const playable = decorateForPlay(exported, game, { assetBase: "./" });
  const stats = storyStats(exported);
  const assets = [...copy.values()];

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<title>${escapeHtml(playable.title)}</title>
<link rel="stylesheet" href="./player.css" />
</head>
<body>
<div id="iv-root"></div>
<script>window.__INTERACTIVE__ = ${JSON.stringify({ story: playable, config: { mode: "offline" } }).replace(/</g, "\\u003c")};</script>
<script src="./player.js"></script>
</body>
</html>`;

  const readme = `《${playable.title}》· 互动影游离线包
====================================

打开方式
  双击 index.html 用浏览器打开即可游玩（Chrome / Edge / Safari 都行）。
  不要只把 index.html 单独拖出去——assets 目录要跟它放在一起。

内容
  节点 ${stats.nodes} · 选项 ${stats.choices} · 结局 ${stats.endings} · 素材 ${assets.length}
  存档与结局解锁记录存在浏览器 localStorage 里（换浏览器 = 重新开始）。

分享
  整个文件夹打包发给别人，或上传到任意静态托管（OSS / GitHub Pages / Netlify），
  index.html 就是入口；手机浏览器可直接玩。

声明
  由 H3 导演工作台导出（互动影游 · 独立作品）。`;

  res.attachment(`${store.safeName(playable.title)}-互动影游.zip`);
  const archive = archiver("zip", { zlib: { level: 6 } });
  archive.on("error", (error) => res.destroy(error));
  archive.pipe(res);
  archive.append(html, { name: "index.html" });
  archive.append(JSON.stringify(playable, null, 2), { name: "story.json" });
  archive.append(readme, { name: "README.txt" });
  archive.file(path.join(store.ROOT, "public", "interactive", "player.js"), { name: "player.js" });
  archive.file(path.join(store.ROOT, "public", "interactive", "player.css"), { name: "player.css" });
  for (const [rel, target] of copy) {
    archive.file(mediaAbs(game.id, rel), { name: target });
  }
  await archive.finalize();
  return stats;
}

/* ---------------- 路由 ---------------- */

/* ---------------- 上传文件 → 分析 / 建作品 ---------------- */

function stemOf(name) {
  return String(name || "未命名").replace(/\.[^.]+$/, "") || "未命名";
}

function analysisSummary(name, result, size) {
  const stats = ingest.summarize(result.scenes || [], result.warnings || []);
  const preview = (result.scenes || []).slice(0, 6).map((scene, index) => ({
    code: scene.code || String(index + 1).padStart(2, "0"),
    title: scene.title,
    lines: (scene.lines || []).slice(0, 3).map((line) => ({
      kind: line.kind,
      speaker: line.speaker || "",
      text: String(line.text || "").slice(0, 60)
    })),
    choices: scene.choices?.length || 0,
    play: scene.gameplay && scene.gameplay.kind !== "scene" ? scene.gameplay.kind : "",
    prompt: scene.prompt ? String(scene.prompt).slice(0, 90) : ""
  }));
  const kindLabel = {
    design: "策划文档（立项级）",
    txt: "剧本文本",
    md: "剧本文本",
    docx: "Word 剧本",
    srt: "字幕稿",
    vtt: "字幕稿",
    csv: "分镜表",
    tsv: "分镜表",
    xlsx: "Excel 分镜表",
    json: "JSON",
    story: "互动 story"
  };
  const isDesign = result.kind === "design";
  const endings = result.endings || [];
  const sceneList = result.scenes || [];
  const playScenes = sceneList.filter((scene) => scene.gameplay && scene.gameplay.kind && scene.gameplay.kind !== "scene");
  const qteScenes = playScenes.filter((scene) => scene.gameplay.kind === "qte");
  const promptScenes = sceneList.filter((scene) => scene.prompt);
  if (isDesign) {
    // 一关写了多条分镜提示词会拆成多镜：关数按 levelCode 去重，镜数就是场景数
    const levelKeys = new Set(sceneList.map((scene) => String(scene.levelCode || scene.code || "").split(".")[0]).filter(Boolean));
    stats.levels = levelKeys.size || sceneList.length;
    stats.shots = sceneList.length;
    stats.endings = endings.length;
    stats.branches = result.branches || (result.scenes || []).filter((scene) => (scene.choices?.length || 0) >= 2).length;
    stats.gameplay = playScenes.length;
    stats.qte = qteScenes.length;
    stats.prompts = promptScenes.length;
  }
  const playNote = playScenes.length
    ? `；${playScenes.length} 关写了玩法（${qteScenes.length} 关限时 QTE 已生效${playScenes.length > qteScenes.length ? `，${playScenes.length - qteScenes.length} 关探索 / 解谜等补热点坐标` : ""}）`
    : "";
  const promptNote = promptScenes.length ? `；${promptScenes.length} 镜带分镜提示词` : "";
  const shotNote =
    isDesign && stats.shots > (stats.levels || 0)
      ? `；一关多场景的按提示词条数拆成了 ${stats.shots} 镜，按顺序串在主线里，抉择挂在最后一镜`
      : "";
  return {
    name,
    kind: result.kind,
    kindLabel: kindLabel[result.kind] || "文件",
    size,
    title: stemOf(name),
    usable: isDesign ? Boolean(result.scenes?.length) : true,
    design: isDesign ? { levels: stats.levels || 0, shots: stats.shots || 0, branches: stats.branches || 0, endings: endings.length } : undefined,
    hint: isDesign
      ? endings.length >= 2
        ? `按策划文档抽出了 ${stats.levels || 0} 关 ${stats.shots || 0} 镜 / ${stats.branches || 0} 个抉择 / ${endings.length} 个结局；关卡之间按「核心抉择」生成分支，结局按清单挂成判定选项${playNote}${promptNote}${shotNote}`
        : `按策划文档抽出了 ${stats.levels || 0} 关 ${stats.shots || 0} 镜 / ${stats.branches || 0} 个抉择；文档里没读到结局清单，先给一个占位结局${playNote}${promptNote}${shotNote}`
      : undefined,
    stats,
    preview,
    warnings: result.warnings || [],
    nodes: result.kind === "story" ? (result.story?.nodes || []).length : undefined
  };
}

/** 把新生成的一段接到已有故事后面（保留原分支和结局） */
function appendStory(base, incoming) {
  const fresh = (incoming.nodes || []).filter((node) => node.kind !== "ending");
  if (!fresh.length) return base;
  const endings = base.nodes.filter((node) => node.kind === "ending");
  const ending = endings[0] || null;
  const scopes = base.nodes.filter((node) => node.kind !== "ending");
  // 优先插在「原来直接指向结局的那个节点」和结局之间，其次找没有出口的尾巴
  const beforeEnding = ending
    ? [...scopes].reverse().find((node) => node.next === ending.id && !(node.choices || []).length)
    : null;
  const openTail = [...scopes].reverse().find((node) => !node.next && !(node.choices || []).length);
  const anchor = beforeEnding || openTail;
  if (anchor) anchor.next = fresh[0].id;
  if (ending) fresh[fresh.length - 1].next = ending.id;

  // 编号顺延，别和已有节点撞号
  const maxCode = scopes.reduce((max, node) => {
    const n = Number(String(node.code).match(/^\d+/)?.[0] || 0);
    return Number.isFinite(n) ? Math.max(max, n) : max;
  }, 0);
  for (const node of fresh) {
    const match = String(node.code).match(/^(\d+)(.*)$/);
    if (!match) continue;
    node.code = `${String(maxCode + Number(match[1])).padStart(2, "0")}${match[2]}`;
  }
  // 结局跟着往后排，别和新来的节点撞号
  const freshSpan = fresh.reduce((max, node) => {
    const n = Number(String(node.code).match(/^\d+/)?.[0] || 0);
    return Number.isFinite(n) ? Math.max(max, n) : max;
  }, maxCode);
  endings.forEach((node, index) => {
    node.code = String(freshSpan + index + 1).padStart(2, "0");
  });

  base.nodes = [...scopes, ...fresh, ...endings];
  if (!base.startNodeId) base.startNodeId = scopes[0]?.id || fresh[0].id;
  return base;
}

export function mount(app, wrap) {
  // 作品自己的素材目录
  app.use(
    "/interactive-media/:gid",
    (req, res, next) => {
      const gid = String(req.params.gid || "");
      if (!/^game_[A-Za-z0-9_-]+$/.test(gid)) {
        res.status(400).json({ ok: false, error: "作品标识不合法" });
        return;
      }
      res.setHeader("Cache-Control", "no-cache");
      express.static(mediaDir(gid), { index: false })(req, res, next);
    }
  );

  /* 只分析不落盘：先让人看看切成了几场、认了多少台词 */
  app.post("/api/interactive/analyze", ingestUpload.single("file"), wrap(async (req, res) => {
    if (!req.file?.buffer) throw store.httpError(400, "没有收到文件");
    const name = uploadName(req.file);
    const result = ingest.analyzeFile(name, req.file.buffer);
    const analysis = analysisSummary(name, result, req.file.size);
    if (result.kind === "project") {
      analysis.usable = false;
      analysis.hint = "这是 H3 的项目导出文件：素材和镜头都在项目里，直接用「导入分镜」按项目导入更快";
    }
    res.json({ ok: true, analysis });
  }));

  /* 上传一个文件直接建作品：分析 → 生成骨架 → 落盘 */
  app.post("/api/interactive/games/from-file", ingestUpload.single("file"), wrap(async (req, res) => {
    if (!req.file?.buffer) throw store.httpError(400, "没有收到文件");
    const name = uploadName(req.file);
    const body = req.body || {};
    const result = ingest.analyzeFile(name, req.file.buffer);
    if (result.kind === "project") throw store.httpError(400, "这是 H3 项目导出，请用「导入分镜」按项目导入");

    const title = String(body.title || "").trim() || stemOf(name);
    const aspect = ASPECTS.includes(body.aspect) ? body.aspect : "16:9";

    // 先把故事在内存里拼好，确认能出东西再建作品，避免留下空壳
    let draft;
    if (result.kind === "story") {
      draft = normalizeStory({ ...result.story, id: nid("story"), title, aspect, source: "file" });
    } else {
      if (!result.scenes?.length) throw store.httpError(400, "这个文件里没读到剧情内容（是不是空文件或纯图片？）");
      draft = ingest.buildStory({
        title,
        aspect,
        intro: String(body.intro || "").slice(0, 200),
        scenes: result.scenes,
        endingSpecs: result.endings || [],
        branch: ["linear", "auto", "checkpoint"].includes(body.branch) ? body.branch : "auto",
        interval: Number(body.interval) || 4
      });
    }

    const game = await createGame({ title, aspect, intro: String(body.intro || "").slice(0, 200) });
    let saved;
    try {
      draft.projectId = game.id;
      saved = await saveStory(game, draft);
    } catch (error) {
      await deleteGame(game.id).catch(() => {});
      throw error;
    }
    const { issues, errors, warns } = validateStory(saved);
    res.json({
      ok: true,
      game: await loadGame(game.id),
      story: saved,
      stats: storyStats(saved),
      issues,
      errors,
      warns,
      files: await listMedia(game),
      analysis: analysisSummary(name, result, req.file.size)
    });
  }));

  /* 把上传的文件并进现有作品 */
  app.post("/api/interactive/games/:gid/import-file", ingestUpload.single("file"), wrap(async (req, res) => {
    const game = await loadGame(req.params.gid);
    if (!req.file?.buffer) throw store.httpError(400, "没有收到文件");
    const name = uploadName(req.file);
    const body = req.body || {};
    const result = ingest.analyzeFile(name, req.file.buffer);
    if (result.kind === "project") throw store.httpError(400, "这是 H3 项目导出，请用「导入分镜」按项目导入");
    if (result.kind !== "story" && !result.scenes?.length) throw store.httpError(400, "这个文件里没读到剧情内容");

    const base = await ensureStory(game);
    const incoming =
      result.kind === "story"
        ? normalizeStory({ ...result.story, projectId: game.id, source: "file" }, { projectId: game.id })
        : normalizeStory(
            ingest.buildStory({
              title: base.title,
              aspect: base.aspect,
              intro: base.intro,
              scenes: result.scenes,
              endingSpecs: result.endings || [],
              branch: ["linear", "auto", "checkpoint"].includes(body.branch) ? body.branch : "auto",
              interval: Number(body.interval) || 4
            }),
            { projectId: game.id }
          );

    let merged;
    if (body.mode === "append" && base.nodes?.length) {
      merged = appendStory({ ...base, nodes: base.nodes.map((node) => ({ ...node })) }, incoming);
    } else {
      merged = { ...incoming, startNodeId: incoming.startNodeId };
    }
    if (!merged.title) merged.title = base.title;
    merged.projectId = game.id;
    autoLayout(merged);
    const saved = await saveStory(game, merged);
    const { issues, errors, warns } = validateStory(saved);
    res.json({
      ok: true,
      game: await loadGame(game.id),
      story: saved,
      stats: storyStats(saved),
      issues,
      errors,
      warns,
      files: await listMedia(game),
      imported: result.kind === "story" ? saved.nodes.length : result.scenes.length,
      analysis: analysisSummary(name, result, req.file.size)
    });
  }));

  /** 所有作品的素材汇总：项目管理 / 素材管理里要能看到作品带进来的片源和图片 */
  app.get("/api/interactive/media", wrap(async (_req, res) => {
    const games = await listGames();
    const groups = [];
    for (const game of games) {
      const files = (await listMedia(game)).map((file) => ({ ...file, kind: mediaKind(file.rel) }));
      groups.push({
        id: game.id,
        title: game.title,
        aspect: game.aspect,
        coverUrl: game.coverUrl || "",
        updatedAt: game.updatedAt,
        count: files.length,
        bytes: files.reduce((sum, file) => sum + (file.size || 0), 0),
        files
      });
    }
    res.json({ ok: true, total: groups.reduce((sum, group) => sum + group.count, 0), games: groups });
  }));

  app.get("/api/interactive/games", wrap(async (_req, res) => {
    /* 每部作品都该有自己的「生产项目」，这样项目管理 / 素材管理里能直接看到它 */
    const before = await listGames();
    for (const game of before) {
      if (game.projectId) continue;
      await ensureProjectForGame(game).catch(() => {});
    }
    res.json({ ok: true, games: await listGames() });
  }));

  app.post("/api/interactive/games", wrap(async (req, res) => {
    const body = req.body || {};
    const game = await createGame({ title: body.title, intro: body.intro, aspect: body.aspect });
    res.json({ ok: true, game });
  }));

  app.get("/api/interactive/games/:gid", wrap(async (req, res) => {
    const game = await loadGame(req.params.gid);
    const story = await ensureStory(game);
    const { issues, errors, warns } = validateStory(story);
    res.json({
      ok: true,
      game,
      story,
      stats: storyStats(story),
      issues,
      errors,
      warns,
      files: await listMedia(game)
    });
  }));

  app.put("/api/interactive/games/:gid", wrap(async (req, res) => {
    const game = await loadGame(req.params.gid);
    const body = req.body || {};
    if (body.title || body.intro !== undefined || body.aspect) {
      await saveGameMeta({ ...game, title: body.title ?? game.title, intro: body.intro ?? game.intro, aspect: body.aspect ?? game.aspect });
    }
    if (!body.story) {
      const fresh = await loadGame(req.params.gid);
      return res.json({ ok: true, game: fresh, story: await ensureStory(fresh) });
    }
    const saved = await saveStory(game, body.story);
    const { issues, errors, warns } = validateStory(saved);
    res.json({
      ok: true,
      game: await loadGame(req.params.gid),
      story: saved,
      stats: storyStats(saved),
      issues,
      errors,
      warns,
      files: await listMedia(game)
    });
  }));

  app.delete("/api/interactive/games/:gid", wrap(async (req, res) => {
    await loadGame(req.params.gid);
    await deleteGame(req.params.gid);
    res.json({ ok: true });
  }));

  app.post("/api/interactive/games/:gid/duplicate", wrap(async (req, res) => {
    const game = await duplicateGame(req.params.gid);
    res.json({ ok: true, game });
  }));

  /** 这部作品的「生产项目」：素材库 / 分镜编辑台打开的就是它（短剧那套界面） */
  app.post("/api/interactive/games/:gid/ensure-project", wrap(async (req, res) => {
    const game = await loadGame(req.params.gid);
    const { project, created } = await ensureProjectForGame(game);
    res.json({ ok: true, projectId: project.id, title: project.title, created });
  }));

  /** 分镜提示词对账：镜头空的按节点规则补，镜头里改过的拉回节点 */
  app.post("/api/interactive/games/:gid/sync-prompts", wrap(async (req, res) => {
    const game = await loadGame(req.params.gid);
    const { project } = await ensureProjectForGame(game);
    const story = await ensureStory(game);
    const { filled, pulled } = reconcileShotPrompts(story, project);
    if (filled || pulled) {
      await store.saveProject(project);
      await saveStory(game, story);
    }
    res.json({ ok: true, projectId: project.id, filled, pulled });
  }));

  // 从短剧分镜导入（素材复制进作品）
  app.post("/api/interactive/games/:gid/import", wrap(async (req, res) => {    const game = await loadGame(req.params.gid);
    const body = req.body || {};
    if (!body.projectId) throw store.httpError(400, "请先选一个短剧项目");
    const project = await store.loadProject(String(body.projectId));
    const { story, imported } = await importShots(game, project, body);
    const { issues, errors, warns } = validateStory(story);
    res.json({
      ok: true,
      game: await loadGame(game.id),
      story,
      imported,
      stats: storyStats(story),
      issues,
      errors,
      warns,
      files: await listMedia(game)
    });
  }));

  app.post("/api/interactive/games/:gid/sync-media", wrap(async (req, res) => {
    const game = await loadGame(req.params.gid);
    const source = ["final", "preview", "upscale", "auto"].includes(req.body?.source) ? req.body.source : "auto";
    const { story, changed } = await syncMedia(game, source);
    res.json({ ok: true, story, changed, stats: storyStats(story), files: await listMedia(game) });
  }));

  app.post("/api/interactive/games/:gid/layout", wrap(async (req, res) => {
    const game = await loadGame(req.params.gid);
    const story = await ensureStory(game);
    autoLayout(story);
    const saved = await saveStory(game, story);
    res.json({ ok: true, story: saved, stats: storyStats(saved) });
  }));

  /* ---- 短剧镜头绑定：图 / 片在短剧那边做，互动这边只绑 + 取 + 看缺口 ---- */

  /** 能绑的镜头清单（章 → 镜，每镜标着有没有片 / 首帧图） */
  app.get("/api/interactive/games/:gid/shot-options", wrap(async (req, res) => {
    const projectId = String(req.query.projectId || "");
    if (!projectId) throw store.httpError(400, "先选一个短剧项目");
    const data = await shotOptions(projectId);
    res.json({ ok: true, ...data });
  }));

  /** 绑定 / 解绑一个节点 */
  app.post("/api/interactive/games/:gid/nodes/:nid/link", wrap(async (req, res) => {
    const game = await loadGame(req.params.gid);
    const story = await ensureStory(game);
    const node = story.nodes.find((n) => n.id === req.params.nid);
    if (!node) throw store.httpError(404, "作品里没有这个节点");
    const body = req.body || {};
    await linkNodeToShot(game, story, node, body.projectId, String(body.shotId || ""));
    const saved = await saveStory(game, story);
    res.json({ ok: true, story: saved, node: saved.nodes.find((n) => n.id === node.id), stats: storyStats(saved) });
  }));

  /** 按顺序自动绑定：互动节点依次对到短剧镜头 */
  app.post("/api/interactive/games/:gid/link-auto", wrap(async (req, res) => {
    const game = await loadGame(req.params.gid);
    const body = req.body || {};
    if (!body.projectId) throw store.httpError(400, "先选一个短剧项目");
    const project = await store.loadProject(String(body.projectId));
    const { story, linked, nodes, shots } = await autoLink(game, project, body);
    res.json({ ok: true, story, linked, nodes, shots, stats: storyStats(story) });
  }));

  /** 取图 / 取片：从绑定的镜头把素材拉进作品（nodeId 传了就只处理这一条） */
  app.post("/api/interactive/games/:gid/pull-media", wrap(async (req, res) => {
    const game = await loadGame(req.params.gid);
    const body = req.body || {};
    const { story, pulled, missing } = await pullFromShots(game, {
      what: body.what,
      nodeId: body.nodeId,
      overwrite: body.overwrite !== false
    });
    res.json({ ok: true, story, pulled, missing, stats: storyStats(story), files: await listMedia(game) });
  }));

  /** 生产清单：每个节点绑了哪条镜头、有没有图 / 片 */
  app.get("/api/interactive/games/:gid/production", wrap(async (req, res) => {
    const game = await loadGame(req.params.gid);
    const data = await productionList(game);
    res.json({ ok: true, ...data });
  }));

  /* ---- 作品分镜台：按播放顺序把所有镜头列成一条生产线 ---- */

  /** 分镜台：一镜一行的生产表 */
  app.get("/api/interactive/games/:gid/shotboard", wrap(async (req, res) => {
    const game = await loadGame(req.params.gid);
    const data = await shotBoard(game);
    res.json({ ok: true, ...data });
  }));

  /** 分镜台上直接改这一镜（提示词 / 标题 / 台词 / 参考图） */
  app.patch("/api/interactive/games/:gid/nodes/:nid", wrap(async (req, res) => {
    const game = await loadGame(req.params.gid);
    const data = await patchNodeFields(game, req.params.nid, req.body || {});
    res.json({ ok: true, ...data });
  }));

  /** 按素材库给所有节点配参考图（谁提到角色 / 场景 / 道具，就把它那张图挂上） */
  app.post("/api/interactive/games/:gid/shots/autofill", wrap(async (req, res) => {
    const game = await loadGame(req.params.gid);
    const data = await autofillRefs(game, req.body || {});
    res.json({ ok: true, ...data, files: await listMedia(game) });
  }));

  /** 从分镜台选一镜的画面搬过来（同一条支线复用图 / 片） */
  app.post("/api/interactive/games/:gid/nodes/:nid/use-node", wrap(async (req, res) => {
    const game = await loadGame(req.params.gid);
    const story = await ensureStory(game);
    const node = story.nodes.find((item) => item.id === req.params.nid);
    if (!node) throw store.httpError(404, "作品里没有这个节点");
    const fromNodeId = String(req.body?.fromNodeId || "");
    if (!fromNodeId) throw store.httpError(400, "先选一条分镜");
    const { got, from } = await useNodeMedia(game, story, node, fromNodeId);
    const saved = await saveStory(game, story);
    const { issues, errors, warns } = validateStory(saved);
    res.json({
      ok: true,
      from,
      got,
      story: saved,
      node: saved.nodes.find((item) => item.id === node.id),
      stats: storyStats(saved),
      issues,
      errors,
      warns,
      files: await listMedia(game)
    });
  }));

  /** 一键串联：按顺序绑短剧镜头 + 把图 / 片全取进作品 */
  app.post("/api/interactive/games/:gid/shots/wire", wrap(async (req, res) => {
    const game = await loadGame(req.params.gid);
    const projectId = String(req.body?.projectId || "");
    if (!projectId) throw store.httpError(400, "先选一个短剧项目");
    const project = await store.loadProject(projectId);
    const data = await wireUp(game, project, req.body || {});
    const { issues, errors, warns } = validateStory(data.story);
    res.json({
      ok: true,
      linked: data.linked,
      nodes: data.nodes,
      shots: data.shots,
      pulled: data.pulled,
      missing: data.missing,
      story: data.story,
      stats: storyStats(data.story),
      issues,
      errors,
      warns,
      files: await listMedia(game)
    });
  }));

  /* ---- 作品素材库：角色 / 场景 / 道具 ---- */

  /** 素材库清单 */
  app.get("/api/interactive/games/:gid/assets", wrap(async (req, res) => {
    const game = await loadGame(req.params.gid);
    const assets = await listAssets(game);
    res.json({ ok: true, assets, totals: assetTotals(assets) });
  }));

  /** 新建一条素材 */
  app.post("/api/interactive/games/:gid/assets", wrap(async (req, res) => {
    const game = await loadGame(req.params.gid);
    const body = req.body || {};
    const { asset, created, assets } = await createAsset(game, body);
    res.json({ ok: true, asset, created, assets, totals: assetTotals(assets) });
  }));

  /** 从作品剧情整理素材清单（角色 / 场景 / 道具 + 提示词） */
  app.post("/api/interactive/games/:gid/assets/suggest", wrap(async (req, res) => {
    const game = await loadGame(req.params.gid);
    const story = await ensureStory(game);
    const data = await suggestAssets(game, story, { useLlm: req.body?.useLlm !== false });
    res.json({ ok: true, ...data });
  }));

  /** 把整理结果落成素材（同名同类型跳过） */
  app.post("/api/interactive/games/:gid/assets/apply", wrap(async (req, res) => {
    const game = await loadGame(req.params.gid);
    const { created, skipped, assets } = await applyAssets(game, req.body?.items);
    res.json({ ok: true, created, skipped, assets, totals: assetTotals(assets) });
  }));

  /** 改一条素材（名字 / 描述 / 提示词 / 类型 / 画幅 / 封面） */
  app.put("/api/interactive/games/:gid/assets/:aid", wrap(async (req, res) => {
    const game = await loadGame(req.params.gid);
    const { asset, assets } = await updateAsset(game, req.params.aid, req.body || {});
    res.json({ ok: true, asset, assets, totals: assetTotals(assets) });
  }));

  app.delete("/api/interactive/games/:gid/assets/:aid", wrap(async (req, res) => {
    const game = await loadGame(req.params.gid);
    const { removed, assets } = await deleteAsset(game, req.params.aid);
    res.json({ ok: true, removed, assets, totals: assetTotals(assets) });
  }));

  /** 给素材出图（提示词 + 画幅 + 可选参考图） */
  app.post("/api/interactive/games/:gid/assets/:aid/generate", wrap(async (req, res) => {
    const game = await loadGame(req.params.gid);
    const data = await generateAssetImage(game, req.params.aid, req.body || {});
    res.json({ ok: true, ...data });
  }));

  /** 上传一张图进这条素材 */
  app.post("/api/interactive/games/:gid/assets/:aid/upload", upload.single("file"), wrap(async (req, res) => {
    const game = await loadGame(req.params.gid);
    const data = await uploadAssetImage(game, req.params.aid, req.file, req.body?.label);
    res.json({ ok: true, ...data });
  }));

  /**
   * 节点出画面：和短剧「视频生产」一个口径——分镜提示词 + 参考图 + 首帧 + 时长 + 画幅。
   * mode=image 出一张定帧；mode=video 出片（没首帧就先按提示词出一张当首帧）。
   * 产物拷进作品自己的 media/，直接挂到节点的 media 上，播放器里马上能看。
   */
  app.post("/api/interactive/games/:gid/nodes/:nid/generate", wrap(async (req, res) => {
    const game = await loadGame(req.params.gid);
    const story = await ensureStory(game);
    const node = story.nodes.find((n) => n.id === req.params.nid);
    if (!node) throw store.httpError(404, "作品里没有这个节点");
    const body = req.body || {};
    const prompt = String(body.prompt ?? node.prompt ?? "").trim();
    if (!prompt) throw store.httpError(400, "先写分镜提示词：这一段是投给模型的正文");
    const mode = body.mode === "video" ? "video" : "image";
    const aspect = ASPECTS.includes(String(body.aspect)) ? String(body.aspect) : story.aspect || game.aspect || "16:9";
    const negative = String(body.negative || "").trim();
    const refs = (Array.isArray(body.refs) ? body.refs : [])
      .map((rel) => mediaAbs(game.id, String(rel)))
      .filter((abs) => abs && fs.existsSync(abs));
    const stem = `${node.code || "节点"}-${node.title || "画面"}`.slice(0, 30);

    // tela 的 daemon 可能被超分 / 别的活儿掐掉了，出画面前先确保它在跑（已 ready 时立即返回）
    await tela.ensureServe();

    let imageRel = "";
    let firstNote = "";
    if (mode === "image") {
      const img = await gen.image({ prompt, aspect, negative, refs, seed: Number.isFinite(Number(body.seed)) ? Number(body.seed) : undefined });
      imageRel = await copyIntoGame(game, img.abs, `${stem}-定帧`);
      if (node.media?.kind === "video" && node.media?.rel) {
        // 这一镜已经有片了：定帧只当首帧图挂上去，别把片挤掉（短视频生产逻辑：图 / 片两件东西）
        node.media = { ...node.media, posterRel: imageRel };
        firstNote = `这一镜已有片，定帧挂成首帧图：${imageRel}`;
      } else {
        node.media = { ...(node.media || {}), kind: "image", rel: imageRel, posterRel: "", audioRel: "", durationMs: 0, shotId: "", chapterId: "", source: "custom" };
      }
      node.prompt = prompt;
    } else {
      // 首帧：上一关尾帧（衔接）→ 指定的作品素材 → 节点当前那张图 → 现场按提示词出一张
      let firstAbs = "";
      const wantFirst = String(body.firstFrameRel || "");
      if (wantFirst === "@prev-tail") {
        const prev = prevNodeOf(story, node);
        if (prev?.tailRel && fs.existsSync(mediaAbs(game.id, prev.tailRel))) {
          firstAbs = mediaAbs(game.id, prev.tailRel);
          firstNote = `接上一关尾帧：${prev.tailRel}`;
        } else {
          firstNote = "上一关还没有尾帧，退回自动出首帧";
        }
      } else if (wantFirst) {
        firstAbs = mediaAbs(game.id, wantFirst);
        firstNote = `用作品素材：${wantFirst}`;
      }
      if (!firstAbs && node.media?.kind === "image" && node.media?.rel) {
        firstAbs = mediaAbs(game.id, node.media.rel);
        firstNote = `用本关画面：${node.media.rel}`;
      }
      if (!firstAbs || !fs.existsSync(firstAbs)) {
        const seedImg = await gen.image({ prompt, aspect, negative, refs });
        imageRel = await copyIntoGame(game, seedImg.abs, `${stem}-首帧`);
        firstAbs = mediaAbs(game.id, imageRel);
        firstNote = `现场出了首帧：${imageRel}`;
      }
      const seconds = Math.max(3, Math.min(15, Number(body.seconds) || 6));
      const vid = await gen.video({
        prompt,
        aspect,
        seconds,
        // 首帧永远排在参考图第一位，正文里的 <Picture N> 从第二张开始
        refs: [firstAbs, ...refs.filter((rel) => rel !== firstAbs)]
      });
      const rel = await copyIntoGame(game, vid.abs, `${stem}`);
      node.media = { ...(node.media || {}), kind: "video", rel, posterRel: imageRel, audioRel: "", durationMs: Math.round((vid.duration || seconds) * 1000), shotId: "", chapterId: "", source: "custom" };
      // 出完自动抽尾帧，下一关想接就用得上（衔接选项里会列出来）
      const tailRel = await tailFrameOf(game, vid.abs, `${stem}-尾帧`);
      if (tailRel) node.tailRel = tailRel;
      node.prompt = prompt;
    }

    const saved = await saveStory(game, story);
    const fresh = saved.nodes.find((n) => n.id === node.id);
    const { issues, errors, warns } = validateStory(saved);
    res.json({
      ok: true,
      mode,
      seconds: mode === "video" ? Math.round((fresh.media.durationMs || 0) / 100) / 10 : 0,
      firstFrame: firstNote,
      story: saved,
      node: fresh,
      media: { rel: fresh.media.rel, kind: fresh.media.kind, url: toMediaUrl(game.id, fresh.media.rel) },
      poster: imageRel ? { rel: imageRel, url: toMediaUrl(game.id, imageRel) } : null,
      stats: storyStats(saved),
      issues,
      errors,
      warns,
      files: await listMedia(game)
    });
  }));

  /**
   * 分段重抽：把节点视频某一小段单独重做，再拼回整条。
   * 段首帧从原片里抽，所以接得上；拼完只保留画面（音轨丢掉，互动影游的声音走旁白 / 音效层）。
   */
  app.post("/api/interactive/games/:gid/nodes/:nid/segment", wrap(async (req, res) => {
    const game = await loadGame(req.params.gid);
    const story = await ensureStory(game);
    const node = story.nodes.find((n) => n.id === req.params.nid);
    if (!node) throw store.httpError(404, "作品里没有这个节点");
    if (node.media?.kind !== "video" || !node.media?.rel) throw store.httpError(400, "这一关还没有片：先出整条再来掐段");
    const srcAbs = mediaAbs(game.id, node.media.rel);
    if (!fs.existsSync(srcAbs)) throw store.httpError(404, "片源文件不在了，先重新出片或同步片源");
    const prompt = String(req.body?.prompt ?? node.prompt ?? "").trim();
    if (!prompt) throw store.httpError(400, "先写分镜提示词");

    const total = Number(node.media.durationMs) > 0 ? node.media.durationMs / 1000 : await probeDuration(srcAbs).catch(() => 0);
    if (!(total > 3)) throw store.httpError(400, "这条片太短，没有可掐的段");
    const start = Math.max(0, Math.min(total - 3, Number(req.body?.start) || 0));
    const end = Math.max(start + 3, Math.min(total, Number(req.body?.end) || total));
    const segSec = Math.max(3, Math.min(15, Math.round((end - start) * 10) / 10));
    const aspect = ASPECTS.includes(String(req.body?.aspect)) ? String(req.body.aspect) : story.aspect || game.aspect || "16:9";
    const stem = `${node.code || "节点"}-${node.title || "画面"}`.slice(0, 30);
    const refs = (Array.isArray(req.body?.refs) ? req.body.refs : (node.promptRefs || []))
      .map((rel) => mediaAbs(game.id, String(rel)))
      .filter((abs) => abs && fs.existsSync(abs));

    // 1) 段首帧：从原片这一秒抽，保证和前后接得上
    const frameTmp = path.join(os.tmpdir(), `h3-seg-${Date.now()}.png`);
    await extractFrame(srcAbs, frameTmp, start + 0.05);
    if (!fs.existsSync(frameTmp)) throw store.httpError(500, "没能从原片里抽出这一段的首帧");
    const frameAbs = frameTmp;
    const frameRel = await copyIntoGame(game, frameAbs, `${stem}-第${Math.round(start)}秒首帧`);

    await tela.ensureServe();

    // 2) 只重做这一段
    const segPrompt = `${prompt}\n\n【这一段是整条里第 ${Math.round(start)}–${Math.round(end)} 秒，只生成这一段，接住首帧的机位与光】`;
    const vid = await gen.video({ prompt: segPrompt, aspect, seconds: segSec, refs: [frameAbs, ...refs] });

    // 3) 拼回：原片前半 + 新段 + 原片后半
    const stitchDir = path.join(store.DATA_DIR, "out");
    await fsp.mkdir(stitchDir, { recursive: true });
    const outTmp = path.join(stitchDir, `inv-stitch-${Date.now()}.mp4`);
    const { width, height } = (await probeSizeSafe(srcAbs)) || { width: 0, height: 0 };
    const norm = `fps=24${width && height ? `,scale=${width}:${height}` : ""},setsar=1`;
    const parts = [];
    const nodesIn = [];
    let idx = 0;
    if (start > 0.2) {
      nodesIn.push("-i", srcAbs);
      parts.push(`[${idx}:v]trim=0:${start.toFixed(3)},setpts=PTS-STARTPTS,${norm}[b${idx}]`);
      idx += 1;
    }
    nodesIn.push("-i", vid.abs);
    parts.push(`[${idx}:v]${norm},setpts=PTS-STARTPTS[m${idx}]`);
    const mid = idx;
    idx += 1;
    if (total - end > 0.2) {
      nodesIn.push("-i", srcAbs);
      parts.push(`[${idx}:v]trim=start=${end.toFixed(3)},setpts=PTS-STARTPTS,${norm}[a${idx}]`);
    }
    const order = [];
    if (start > 0.2) order.push(`[b0]`);
    order.push(`[m${mid}]`);
    if (total - end > 0.2) order.push(`[a${mid + 1}]`);
    const filter = `${parts.join(";")};${order.join("")}concat=n=${order.length}:v=1:a=0[v]`;
    await runFfmpeg(["-y", ...nodesIn, "-filter_complex", filter, "-map", "[v]", "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart", outTmp]);
    await fsp.rm(frameTmp, { force: true }).catch(() => {});

    const rel = await copyIntoGame(game, outTmp, `${stem}-重抽${Math.round(start)}-${Math.round(end)}s`);
    const durationSec = await probeDuration(path.join(mediaDir(game.id), rel)).catch(() => total);
    node.media = { ...(node.media || {}), kind: "video", rel, durationMs: Math.round((durationSec || total) * 1000), posterRel: frameRel, source: "custom" };
    const tailRel = await tailFrameOf(game, path.join(mediaDir(game.id), rel), `${stem}-尾帧`);
    if (tailRel) node.tailRel = tailRel;
    await fsp.rm(outTmp, { force: true }).catch(() => {});

    const saved = await saveStory(game, story);
    const { issues, errors, warns } = validateStory(saved);
    res.json({
      ok: true,
      range: { start, end, segSec },
      story: saved,
      node: saved.nodes.find((n) => n.id === node.id),
      media: { rel, kind: "video", url: toMediaUrl(game.id, rel) },
      poster: { rel: frameRel, url: toMediaUrl(game.id, frameRel) },
      stats: storyStats(saved),
      issues,
      errors,
      warns,
      files: await listMedia(game)
    });
  }));

  /** 超分放大：tela 的 RelayVSR 2×（独占显存，跑之前先把 daemon 放掉，和短剧那边一个口径） */
  app.post("/api/interactive/games/:gid/nodes/:nid/upscale", wrap(async (req, res) => {
    const game = await loadGame(req.params.gid);
    const story = await ensureStory(game);
    const node = story.nodes.find((n) => n.id === req.params.nid);
    if (!node) throw store.httpError(404, "作品里没有这个节点");
    if (node.media?.kind !== "video" || !node.media?.rel) throw store.httpError(400, "这一关还没有片，超分无从下手");
    const srcAbs = mediaAbs(game.id, node.media.rel);
    if (!fs.existsSync(srcAbs)) throw store.httpError(404, "片源文件不在了");
    const scale = Math.max(2, Math.min(4, Number(req.body?.scale) || 2));
    const stem = `${node.code || "节点"}-${node.title || "画面"}`.slice(0, 30);
    // tela 的 CLI 写不了带 8.3 短名的 Temp 路径（cannot create output file），放到数据目录里
    const outDir = path.join(store.DATA_DIR, "out");
    await fsp.mkdir(outDir, { recursive: true });
    const outTmp = path.join(outDir, `inv-up-${Date.now()}.mp4`);
    await tela.killDaemon().catch(() => {});
    const result = await tela.upscale(srcAbs, outTmp, { scale, upscaler: "relayvsr" });
    if (!fs.existsSync(outTmp)) throw store.httpError(500, "超分没落盘：看服务日志里的 tela 输出");
    const rel = await copyIntoGame(game, outTmp, `${stem}-超分${scale}x`);
    const size = await probeSizeSafe(path.join(mediaDir(game.id), rel));
    node.media = { ...(node.media || {}), kind: "video", rel, source: "custom" };
    const tailRel = await tailFrameOf(game, path.join(mediaDir(game.id), rel), `${stem}-超分尾帧`);
    if (tailRel) node.tailRel = tailRel;
    await fsp.rm(outTmp, { force: true }).catch(() => {});
    await saveStory(game, story);
    const saved = await ensureStory(game);
    res.json({
      ok: true,
      scale,
      size,
      wallSec: Math.round(result.wallSec * 10) / 10,
      story: saved,
      node: saved.nodes.find((n) => n.id === node.id),
      media: { rel, kind: "video", url: toMediaUrl(game.id, rel) },
      stats: storyStats(saved),
      files: await listMedia(game)
    });
  }));

  app.get("/api/interactive/games/:gid/files", wrap(async (req, res) => {
    const game = await loadGame(req.params.gid);
    res.json({ ok: true, files: await listMedia(game) });
  }));

  app.get("/api/interactive/games/:gid/play", wrap(async (req, res) => {
    const game = await loadGame(req.params.gid);
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.send(await playerHtml(game));
  }));

  app.get("/api/interactive/games/:gid/export", wrap(async (req, res) => {
    const game = await loadGame(req.params.gid);
    const story = await ensureStory(game);
    await exportZip(game, story, res);
  }));

  // 导入素材时用的项目清单（只要 id / 标题 / 镜头数）
  app.get("/api/interactive/sources", wrap(async (_req, res) => {
    const list = await store.listProjects();
    res.json({ ok: true, projects: list.map((p) => ({ id: p.id, title: p.title, aspect: p.aspect, chapters: p.chapters, shots: p.shots })) });
  }));
}
