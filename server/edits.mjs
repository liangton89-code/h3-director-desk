// 自己的剪辑时间线：项目存在 data/edits，素材在 data/media 与 data/out，
// 导出走本机 ffmpeg（server/ffmpeg.mjs），完全不经过任何外部软件的接口。
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { DATA_DIR, newId, httpError } from "./store.mjs";
import { FFMPEG } from "./ffmpeg.mjs";
import { OUT_DIR } from "./gen.mjs";

export const EDITS_DIR = path.join(DATA_DIR, "edits");
export const MEDIA_DIR = path.join(DATA_DIR, "media");
const FPS = 24;
const DEFAULT_FRAMES = 48;

const file = (id) => path.join(EDITS_DIR, `${id}.json`);

async function ensure() {
  await fsp.mkdir(EDITS_DIR, { recursive: true });
  await fsp.mkdir(MEDIA_DIR, { recursive: true });
}

const read = async (id) => {
  const abs = file(String(id || "").replace(/[^a-zA-Z0-9_-]/g, ""));
  if (!fs.existsSync(abs)) throw httpError(404, "没有这条时间线");
  return JSON.parse(await fsp.readFile(abs, "utf8"));
};

const write = async (doc) => {
  await ensure();
  await fsp.writeFile(file(doc.id), JSON.stringify(doc, null, 2), "utf8");
  return doc;
};

export const isImage = (name) => /\.(png|jpe?g|webp|bmp)$/i.test(name);

function mediaPath(name) {
  const clean = String(name || "").replace(/^file:/, "").replace(/[\\/]+/g, "");
  if (!clean) return null;
  for (const dir of [MEDIA_DIR, OUT_DIR]) {
    const abs = path.join(dir, clean);
    if (fs.existsSync(abs)) return abs;
  }
  return null;
}

const total = (track) => (track.clips || []).reduce((max, clip) => Math.max(max, clip.start + clip.frames), 0);

function shape(doc) {
  const video = doc.tracks.find((track) => track.kind === "video") || doc.tracks[0];
  return {
    id: doc.id,
    name: doc.name,
    fps: doc.fps,
    width: doc.width,
    height: doc.height,
    revision: doc.revision,
    frames: video ? total(video) : 0,
    clips: doc.tracks.reduce((sum, track) => sum + (track.clips || []).length, 0),
    updated_at: doc.updated_at
  };
}

export async function list() {
  await ensure();
  const names = await fsp.readdir(EDITS_DIR).catch(() => []);
  const items = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    try {
      items.push(shape(JSON.parse(await fsp.readFile(path.join(EDITS_DIR, name), "utf8"))));
    } catch {
      /* 坏文件跳过 */
    }
  }
  return items.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
}

export async function get(id) {
  const doc = await read(id);
  const used = new Set(
    doc.tracks.flatMap((track) => (track.clips || []).map((clip) => clip.source)).filter(Boolean)
  );
  const sources = {};
  for (const name of used) {
    const abs = mediaPath(name);
    if (!abs) continue;
    sources[name] = {
      url: abs.startsWith(OUT_DIR) ? `/api/gen/file/${encodeURIComponent(path.basename(abs))}` : `/api/media/${encodeURIComponent(path.basename(abs))}`,
      image: isImage(abs)
    };
  }
  return { edit: doc, sources };
}

export async function create({ name, width = 1344, height = 768 } = {}) {
  const now = new Date().toISOString();
  const doc = {
    id: newId("ed"),
    name: String(name || "新时间线").slice(0, 60),
    fps: FPS,
    width,
    height,
    revision: 1,
    updated_at: now,
    tracks: [
      { id: "v1", kind: "video", clips: [] },
      { id: "a1", kind: "audio", clips: [] }
    ]
  };
  return write(doc);
}

const clipIndex = (doc, id) => {
  for (const track of doc.tracks) {
    const index = (track.clips || []).findIndex((clip) => clip.id === id);
    if (index >= 0) return { track, index, clip: track.clips[index] };
  }
  return null;
};

function sortClips(track) {
  track.clips.sort((a, b) => a.start - b.start);
  let cursor = 0;
  for (const clip of track.clips) {
    clip.start = cursor;
    cursor += clip.frames;
  }
}

function applyOne(doc, op) {
  const kind = String(op?.op || "");
  const ids = Array.isArray(op?.clip_ids) ? op.clip_ids.map(String) : [];
  const video = doc.tracks.find((track) => track.kind === "video");

  if (kind === "insert") {
    const name = String(op.source || "").replace(/^file:/, "");
    const abs = mediaPath(name);
    if (!abs) throw httpError(400, `找不到素材：${op.source}`);
    const at = Math.max(0, Number(op.at) || 0);
    const frames = Number(op.frames) > 0 ? Number(op.frames) : DEFAULT_FRAMES;
    const clip = { id: newId("c"), start: at, frames, source: path.basename(abs), note: String(op.note || "") };
    video.clips.push(clip);
    sortClips(video);
    return { new_clip_ids: [clip.id] };
  }

  if (kind === "note" || kind === "describe") {
    for (const id of ids) {
      const found = clipIndex(doc, id);
      if (found) found.clip.note = String(op.text || "");
    }
    return { new_clip_ids: [] };
  }

  if (kind === "remove") {
    for (const id of ids) {
      const found = clipIndex(doc, id);
      if (found) found.track.clips.splice(found.index, 1);
    }
    for (const track of doc.tracks) sortClips(track);
    return { new_clip_ids: [] };
  }

  if (kind === "trim") {
    const frame = Number(op.frame);
    if (!Number.isFinite(frame)) throw httpError(400, "trim 需要 frame");
    for (const id of ids) {
      const found = clipIndex(doc, id);
      if (!found) continue;
      const clip = found.clip;
      if (op.edge === "start") {
        const cut = Math.min(Math.max(0, frame - clip.start), clip.frames - 1);
        clip.frames -= cut;
      } else {
        clip.frames = Math.min(Math.max(1, frame - clip.start), clip.frames);
      }
    }
    for (const track of doc.tracks) sortClips(track);
    return { new_clip_ids: [] };
  }

  if (kind === "split") {
    const frame = Number(op.frame);
    if (!Number.isFinite(frame)) throw httpError(400, "split 需要 frame");
    const made = [];
    for (const id of ids) {
      const found = clipIndex(doc, id);
      if (!found) continue;
      const clip = found.clip;
      const cut = frame - clip.start;
      if (cut <= 0 || cut >= clip.frames) continue;
      const right = { ...clip, id: newId("c"), start: clip.start + cut, frames: clip.frames - cut };
      clip.frames = cut;
      found.track.clips.push(right);
      made.push(right.id);
    }
    for (const track of doc.tracks) sortClips(track);
    return { new_clip_ids: made };
  }

  if (kind === "duplicate") {
    const made = [];
    for (const id of ids) {
      const found = clipIndex(doc, id);
      if (!found) continue;
      const copy = { ...found.clip, id: newId("c") };
      found.track.clips.push(copy);
      made.push(copy.id);
    }
    for (const track of doc.tracks) sortClips(track);
    return { new_clip_ids: made };
  }

  if (kind === "move") {
    const frames = Number(op.frames) || 0;
    for (const id of ids) {
      const found = clipIndex(doc, id);
      if (found) found.clip.start = Math.max(0, found.clip.start + frames);
    }
    for (const track of doc.tracks) sortClips(track);
    return { new_clip_ids: [] };
  }

  if (kind === "remove_gaps") {
    for (const track of doc.tracks) sortClips(track);
    return { new_clip_ids: [] };
  }

  throw httpError(400, `不认识的剪辑操作：${kind}`);
}

/** 一次原子操作批：全部成功才保存一次。 */
export async function operate(id, { revision, operations } = {}) {
  const doc = await read(id);
  if (Number(revision) !== doc.revision) {
    throw httpError(409, "时间线改过了，先重新读一遍", { edit: doc, current_revision: doc.revision });
  }
  const list = Array.isArray(operations) ? operations.slice(0, 64) : [];
  if (!list.length) throw httpError(400, "没有给操作");
  const results = [];
  for (const op of list) results.push(applyOne(doc, op));
  doc.revision += 1;
  doc.updated_at = new Date().toISOString();
  await write(doc);
  return { edit: doc, results };
}

function run(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(FFMPEG, args, { windowsHide: true });
    let err = "";
    child.stderr.on("data", (chunk) => {
      err += chunk.toString();
      if (err.length > 20000) err = err.slice(-20000);
    });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(err.split("\n").slice(-6).join("\n")))));
  });
}

/** 导出成 MP4：每个片段按帧数裁剪/定格，统一画布，再拼接。 */
export async function exportMp4(id) {
  const doc = await read(id);
  const video = doc.tracks.find((track) => track.kind === "video");
  const clips = (video?.clips || []).filter((clip) => clip.frames > 0);
  if (!clips.length) throw httpError(400, "时间线上还没有片段");

  const args = ["-y", "-hide_banner"];
  const chains = [];
  clips.forEach((clip, index) => {
    const abs = mediaPath(clip.source);
    if (!abs) throw httpError(400, `素材丢了：${clip.source}`);
    const seconds = (clip.frames / FPS).toFixed(3);
    if (isImage(abs)) {
      args.push("-loop", "1", "-framerate", String(FPS), "-t", seconds, "-i", abs);
    } else {
      args.push("-t", seconds, "-i", abs);
    }
    chains.push(
      `[${index}:v]fps=${FPS},scale=${doc.width}:${doc.height}:force_original_aspect_ratio=decrease,` +
        `pad=${doc.width}:${doc.height}:(ow-iw)/2:(oh-ih)/2,setsar=1[v${index}]`
    );
  });
  const inputs = clips.map((_, index) => `[v${index}]`).join("");
  chains.push(`${inputs}concat=n=${clips.length}:v=1:a=0[out]`);
  await ensure();
  const name = `${doc.id}-${Date.now()}.mp4`;
  const abs = path.join(OUT_DIR, name);
  args.push("-filter_complex", chains.join(";"), "-map", "[out]", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-movflags", "+faststart", abs);
  await run(args);
  return { file: name, url: `/api/gen/file/${encodeURIComponent(name)}`, bytes: fs.statSync(abs).size };
}

/** 上传素材进 data/media。 */
export async function saveMedia(tmpPath, original) {
  await ensure();
  const ext = path.extname(original || "").toLowerCase() || ".bin";
  const name = `${newId("m")}${ext}`;
  await fsp.rename(tmpPath, path.join(MEDIA_DIR, name));
  return { file: name, url: `/api/media/${encodeURIComponent(name)}` };
}

export function resolveMedia(name) {
  const abs = mediaPath(name);
  if (!abs) throw httpError(404, "素材不在了");
  return abs;
}
