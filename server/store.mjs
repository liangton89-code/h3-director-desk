// 本地落盘：项目 / 资产 / 镜头产物 全部存在 data/ 下，可随项目整体打包。
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
export const DATA_DIR = process.env.DIRECTOR_DATA
  ? path.resolve(process.env.DIRECTOR_DATA)
  : path.join(ROOT, "data");
export const PROJECTS_DIR = path.join(DATA_DIR, "projects");
export const IMPORTED_WF_DIR = path.join(DATA_DIR, "workflows");
export const BUILTIN_WF_DIR = path.join(ROOT, "workflows");
export const THUMB_DIR = path.join(DATA_DIR, "tmp");

export function ensureDirs() {
  for (const dir of [DATA_DIR, PROJECTS_DIR, IMPORTED_WF_DIR, THUMB_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export const newId = (prefix = "id") =>
  `${prefix}_${Date.now().toString(36)}${crypto.randomBytes(3).toString("hex")}`;

export function safeName(name, fallback = "file") {
  const base = String(name || "")
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
    .trim();
  return base || fallback;
}

export function projectDir(id) {
  return path.join(PROJECTS_DIR, safeName(id));
}

export async function readJson(file, fallback = null) {
  try {
    // PowerShell / 记事本另存会带 BOM，JSON.parse 见到 \uFEFF 直接炸，这里统一剥掉
    const text = (await fsp.readFile(file, "utf8")).replace(/^\uFEFF/, "");
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

let tmpSeq = 0;

export async function writeJson(file, value) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  // 同一进程内并发写同一文件时，tmp 名必须唯一，否则先完成的 rename 会把后一个的 tmp 弄没
  tmpSeq += 1;
  const tmp = `${file}.${process.pid}.${tmpSeq}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(value, null, 2), "utf8");
  await fsp.rename(tmp, file);
}

const projectFile = (dir) => path.join(dir, "project.json");

/** 每个项目的写盘队列（保证串行） */
const saveQueues = new Map();

export async function listProjects() {
  ensureDirs();
  const entries = await fsp.readdir(PROJECTS_DIR, { withFileTypes: true }).catch(() => []);
  const out = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const project = await readJson(projectFile(path.join(PROJECTS_DIR, entry.name)));
    if (project) out.push(summarize(project));
  }
  return out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

export function summarize(project) {
  const chapters = project.chapters || [];
  const shots = chapters.reduce((n, c) => n + (c.shots || []).length, 0);
  const done = chapters.reduce(
    (n, c) => n + (c.shots || []).filter((s) => s.final?.file).length,
    0
  );
  return {
    id: project.id,
    title: project.title,
    intro: project.intro,
    aspect: project.aspect,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    chapters: chapters.length,
    shots,
    done,
    assets: (project.assets || []).length,
  };
}

export function emptyProject({ title, intro, aspect, resolution, workflows } = {}) {
  const now = new Date().toISOString();
  return {
    version: 1,
    id: newId("proj"),
    title: title || "未命名项目",
    intro: intro || "",
    aspect: aspect || "9:16",
    resolution: resolution || "360P",
    createdAt: now,
    updatedAt: now,
    workflows: {
      preview: "h3-sequence-api",
      production: "",
      upscale: "relayvsr-upscale",
      ...(workflows && typeof workflows === "object" ? workflows : {})
    },
    chapters: [],
    assets: [],
  };
}

export async function loadProject(id) {
  const dir = projectDir(id);
  const project = await readJson(projectFile(dir));
  if (!project) throw httpError(404, "项目不存在");
  return project;
}

/**
 * 丢掉「记录还在、文件已经没了」的媒体引用。
 * 文件被手动删掉 / 被清理脚本带走时，界面会渲染出空播放器或漏掉整版，所以读项目时顺手自愈。
 * 返回是否改动过（改动过就落盘）。
 */
export async function pruneMissingMedia(project) {
  const exists = async (abs) => Boolean(abs) && (await fsp.access(abs).then(() => true).catch(() => false));
  const root = projectDir(project.id);
  const absOf = (rel) => (rel ? path.join(root, rel) : "");
  let changed = false;

  const keep = async (ref) => {
    if (!ref || !ref.rel) return ref || null;
    return (await exists(absOf(ref.rel))) ? ref : null;
  };

  for (const chapter of project.chapters || []) {
    for (const shot of chapter.shots || []) {
      for (const key of ["preview", "final", "upscale", "tail", "background"]) {
        if (!shot[key]?.rel) continue;
        const kept = await keep(shot[key]);
        if (!kept) {
          shot[key] = null;
          changed = true;
        }
      }
      if (Array.isArray(shot.previews) && shot.previews.length) {
        const kept = [];
        for (const ref of shot.previews) {
          if (await keep(ref)) kept.push(ref);
          else changed = true;
        }
        shot.previews = kept;
        if (shot.previews.length && !shot.previews.some((ref) => ref.rel === shot.preview?.rel)) {
          shot.preview = shot.previews[0];
          changed = true;
        }
      }
      if (Array.isArray(shot.segments)) {
        for (const seg of shot.segments) {
          if (seg.media?.rel && !(await exists(absOf(seg.media.rel)))) {
            seg.media = null;
            changed = true;
          }
        }
      }
      if (shot.edit?.result?.rel && !(await exists(absOf(shot.edit.result.rel)))) {
        shot.edit.result = null;
        changed = true;
      }
    }
  }
  // 生产台合并出来的项目级片子
  if (Array.isArray(project.merges)) {
    const kept = [];
    for (const merge of project.merges) {
      if (await keep(merge)) kept.push(merge);
      else changed = true;
    }
    if (kept.length !== project.merges.length) project.merges = kept;
  }
  return changed;
}

/** 旧的读-改-写快照保存时，把磁盘上新落位的变体/声音补回来，避免并发把已生成的素材登记覆盖掉 */
async function mergeAssetMedia(project) {
  const disk = await readJson(projectFile(projectDir(project.id)));
  if (!disk?.assets || !Array.isArray(project.assets)) return;
  for (const asset of project.assets) {
    const old = disk.assets.find((a) => a.id === asset.id);
    if (!old) continue;
    for (const field of ["variants", "sounds"]) {
      const have = new Set((asset[field] || []).map((v) => v && v.id));
      const extra = [];
      for (const v of old[field] || []) {
        if (!v || !v.id || have.has(v.id)) continue;
        if (field === "variants" && !v.file) continue;
        if (v.file) {
          const ok = await fsp.access(assetPath(project.id, asset.id, v.file)).then(() => true).catch(() => false);
          if (!ok) continue;
        }
        extra.push(v);
      }
      if (extra.length) asset[field] = [...(asset[field] || []), ...extra];
    }
  }
}

export async function saveProject(project, opts = {}) {
  project.updatedAt = new Date().toISOString();
  // 同一个项目的写盘串行化：并行请求（比如镜头 + 项目同时改）不会互相覆盖
  const key = project.id;
  const prev = saveQueues.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(async () => {
    if (!opts.fresh) await mergeAssetMedia(project);
    await writeJson(projectFile(projectDir(project.id)), project);
  });
  saveQueues.set(key, next);
  try {
    await next;
  } finally {
    if (saveQueues.get(key) === next) saveQueues.delete(key);
  }
  return project;
}

/**
 * 按项目串行的读-改-写：锁内重新读最新 project.json，交给 fn 修改，再写回。
 * 出图这类长耗时操作结束后必须用它落位，否则并发请求会互相覆盖（已生成的图丢失登记）。
 */
const mutateQueues = new Map();
export async function updateProject(id, fn) {
  const prev = mutateQueues.get(id) || Promise.resolve();
  const job = prev.catch(() => {}).then(async () => {
    const project = await loadProject(id);
    const result = await fn(project);
    await saveProject(project, { fresh: true });
    return result;
  });
  const tail = job.catch(() => {});
  mutateQueues.set(id, tail);
  try {
    return await job;
  } finally {
    if (mutateQueues.get(id) === tail) mutateQueues.delete(id);
  }
}

export async function deleteProject(id) {
  await fsp.rm(projectDir(id), { recursive: true, force: true });
}

export function findShot(project, shotId) {
  for (const chapter of project.chapters || []) {
    const shot = (chapter.shots || []).find((s) => s.id === shotId);
    if (shot) return { chapter, shot };
  }
  return null;
}

export function httpError(status, message, extra) {
  const error = new Error(message);
  error.status = status;
  if (extra) error.extra = extra;
  return error;
}

export function assetPath(projectId, assetId, file) {
  return path.join(projectDir(projectId), "assets", safeName(assetId), safeName(file));
}

export function shotDir(projectId, shotId) {
  return path.join(projectDir(projectId), "shots", safeName(shotId));
}

/** data/projects/<pid>/... 的对外 URL；其它路径一律拒绝。 */
export function toMediaUrl(projectId, absPath) {
  const base = projectDir(projectId);
  const rel = path.relative(base, absPath);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return "";
  return `/media/${encodeURIComponent(projectId)}/${rel.split(path.sep).map(encodeURIComponent).join("/")}`;
}

export function mediaAbsPath(projectId, relPath) {
  const base = projectDir(projectId);
  const abs = path.resolve(base, String(relPath || ""));
  const rel = path.relative(base, abs);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) throw httpError(400, "非法路径");
  return abs;
}
