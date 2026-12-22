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
import * as tela from "./tela.mjs";
import { probeDuration, probeSize, extractTail, extractFrame, runFfmpeg } from "./ffmpeg.mjs";
import { normalizeStory, validateStory, storyStats, autoLayout, STORY_VERSION } from "./interactive.mjs";

const nowIso = () => new Date().toISOString();
const nid = (prefix) => `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const ASPECTS = ["16:9", "9:16", "1:1", "4:3"];

/** 上传文件：剧本/字幕/表格都当纯内存读，32MB 够放几十万字 */
const ingestUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 32 * 1024 * 1024 } });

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
    await store.writeJson(storyFile(copy.id), normalizeStory({ ...story, title: copy.title, projectId: copy.id }, { projectId: copy.id }));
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
      node.media = { ...(node.media || {}), kind: "image", rel: imageRel, posterRel: "", audioRel: "", durationMs: 0, shotId: "", chapterId: "", source: "custom" };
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
