// 资产落盘：建资产、存变体文件。
// HTTP 路由（index.mjs）与 MCP（tools.mjs）共用这一份，两条路进来的字节落盘位置与命名完全一致。
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import * as store from "./store.mjs";

export const MAX_BYTES = 64 * 1024 * 1024;
const MAX_FILES = 200;

const TYPES = new Set(["character", "scene", "prop"]);

const EXT_BY_MIME = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/avif": ".avif",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "video/quicktime": ".mov",
  "audio/mpeg": ".mp3",
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/flac": ".flac",
  "audio/mp4": ".m4a",
  "audio/ogg": ".ogg"
};

export function makeAsset({ type, name, desc }) {
  return {
    id: store.newId("ast"),
    type: type || "character",
    name: name || "未命名",
    desc: desc || "",
    tags: [],
    cover: "",
    variants: [],
    createdAt: new Date().toISOString()
  };
}

/* multer 把文件名当 latin1 解，中文会变成「ææ¾」这种；能转回 UTF-8 就转 */
export function fixUploadName(name) {
  const raw = String(name || "");
  if (!raw || /[\u4e00-\u9fa5]/.test(raw)) return raw;
  try {
    const decoded = Buffer.from(raw, "latin1").toString("utf8");
    if (!decoded.includes("\uFFFD") && /[\u4e00-\u9fa5]/.test(decoded)) return decoded;
  } catch {
    /* 转不了就用原的 */
  }
  return raw;
}

export async function saveVariantFile(projectId, assetId, variantId, buffer, originalName) {
  const ext = (path.extname(originalName || "") || ".png").toLowerCase();
  const fileName = `${variantId}${ext}`;
  const abs = store.assetPath(projectId, assetId, fileName);
  await fsp.mkdir(path.dirname(abs), { recursive: true });
  await fsp.writeFile(abs, buffer);
  return { fileName, url: store.toMediaUrl(projectId, abs) };
}

/* ---------------- 给外部 agent 用：一次把一批文件落成变体 ---------------- */

const isUrl = (text) => /^https?:\/\//i.test(String(text || ""));

/** 读一个来源（本地绝对路径优先，其次 http(s) 链接）；base64 一律不收——那条路慢且会把上下文撑爆。 */
async function loadSource(spec) {
  const raw = String(spec || "").trim();
  if (!raw) throw new Error("空路径");

  let buffer;
  let originalName;

  if (isUrl(raw)) {
    const res = await fetch(raw, { signal: AbortSignal.timeout(120000) });
    if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}`);
    const type = String(res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    buffer = Buffer.from(await res.arrayBuffer());
    const tail = decodeURIComponent(new URL(raw).pathname.split("/").pop() || "");
    originalName = tail || `remote${EXT_BY_MIME[type] || ".png"}`;
    if (!path.extname(originalName) && EXT_BY_MIME[type]) originalName += EXT_BY_MIME[type];
  } else {
    const abs = path.resolve(raw);
    const stat = await fsp.stat(abs).catch(() => null);
    if (!stat || !stat.isFile()) throw new Error(`文件不存在：${abs}`);
    if (stat.size > MAX_BYTES) throw new Error(`文件超过 ${Math.round(MAX_BYTES / 1024 / 1024)}MB：${path.basename(abs)}`);
    buffer = await fsp.readFile(abs);
    originalName = path.basename(abs);
  }

  if (buffer.length > MAX_BYTES) throw new Error(`文件超过 ${Math.round(MAX_BYTES / 1024 / 1024)}MB`);
  return { buffer, originalName, sha1: crypto.createHash("sha1").update(buffer).digest("hex") };
}

/** 资产清单：先看有什么，再决定是新建还是追加。 */
export async function listAssets(projectId, keyword = "") {
  const project = await store.loadProject(projectId);
  const needle = String(keyword || "").trim().toLowerCase();
  const assets = (project.assets || [])
    .filter((a) => {
      if (!needle) return true;
      return `${a.name || ""} ${a.desc || ""} ${a.type || ""}`.toLowerCase().includes(needle);
    })
    .map((a) => ({
      id: a.id,
      name: a.name,
      type: a.type,
      desc: a.desc || "",
      variants: (a.variants || []).length,
      cover: a.cover || ""
    }));
  return { projectId: project.id, title: project.title, total: (project.assets || []).length, assets };
}

/**
 * 把一批来源落成某个资产的变体。
 * - 给了 assetId 就追加到那个资产；否则按 name + type 找同名的，找不到就新建一个。
 * - 同一批里重复的、以及这个资产已经存过的（按 sha1 认），直接跳过，方便 agent 断点重试。
 * 返回结构化结果，措辞交给调用方。
 */
export async function addAsset({ projectId, assetId, name, type, desc, label, files } = {}) {
  const pid = String(projectId || "").trim();
  if (!pid) throw store.httpError(400, "缺少 projectId");
  const list = (Array.isArray(files) ? files : files ? [files] : []).slice(0, MAX_FILES);
  if (!list.length) throw store.httpError(400, "没有给 files");

  const project = await store.loadProject(pid);

  let asset = null;
  if (assetId) {
    asset = (project.assets || []).find((a) => a.id === assetId);
    if (!asset) throw store.httpError(404, "资产不存在");
  } else {
    const cleanName = String(name || "").trim();
    if (!cleanName) throw store.httpError(400, "新建资产必须给 name");
    const cleanType = TYPES.has(String(type || "")) ? String(type) : "character";
    asset = (project.assets || []).find((a) => a.name === cleanName && a.type === cleanType);
    if (!asset) {
      asset = makeAsset({ type: cleanType, name: cleanName, desc: desc || "" });
      project.assets.push(asset);
    } else if (desc !== undefined && String(desc) !== (asset.desc || "")) {
      asset.desc = String(desc);
    }
  }

  const known = new Set((asset.variants || []).map((v) => v.sha1).filter(Boolean));
  const added = [];
  const skipped = [];
  const failed = [];

  for (const spec of list) {
    let loaded;
    try {
      loaded = await loadSource(spec);
    } catch (error) {
      failed.push({ source: String(spec), error: String(error?.message || error) });
      continue;
    }
    if (known.has(loaded.sha1)) {
      skipped.push({ source: String(spec), reason: "已经存过同样的图" });
      continue;
    }
    known.add(loaded.sha1);

    const cleanLabel = String(label || "").trim() || path.basename(loaded.originalName, path.extname(loaded.originalName));
    const variant = {
      id: store.newId("var"),
      label: cleanLabel || "agent 入库",
      note: "",
      source: isUrl(spec) ? "link" : "upload",
      sha1: loaded.sha1,
      createdAt: new Date().toISOString()
    };
    const saved = await saveVariantFile(pid, asset.id, variant.id, loaded.buffer, loaded.originalName);
    variant.file = saved.fileName;
    variant.url = saved.url;
    asset.variants.push(variant);
    if (!asset.cover) asset.cover = variant.id;
    added.push({ variantId: variant.id, label: variant.label, url: variant.url });
  }

  if (added.length) {
    project.updatedAt = new Date().toISOString();
    await store.saveProject(project);
  }

  return {
    projectId: pid,
    assetId: asset.id,
    assetName: asset.name,
    cover: asset.cover || "",
    variants: (asset.variants || []).length,
    added,
    skipped,
    failed
  };
}
