// 第二次迁移：把旧工作台《上游》剩余素材（参考图变体、尾帧、音色、API 工作流、成片）
// 补齐导入新工作台 data/，不改动已生成的 45 节分镜与已有预览。
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const OLD_DIR = "D:\\duanju\\上游";
const OLD_IMG = path.join(OLD_DIR, "图片");
const REDO_DIR = "D:\\ComfyUI\\output\\video\\上游重做";
const OLD_WF_DIR = "D:\\duanju\\工作流\\上游";
const DATA_DIR = path.join(ROOT, "data");
const PROJECTS_DIR = path.join(DATA_DIR, "projects");
const IMPORTED_WF_DIR = path.join(DATA_DIR, "workflows");

const newId = (prefix) =>
  `${prefix}_${Date.now().toString(36)}${crypto.randomBytes(3).toString("hex")}`;
const safeName = (n, f = "file") =>
  String(n || "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim() || f;
const readJson = async (file) =>
  JSON.parse((await fsp.readFile(file, "utf8")).replace(/^\uFEFF/, ""));
const writeJson = async (file, value) => {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(value, null, 2), "utf8");
  await fsp.rename(tmp, file);
};

// ---------- 定位新项目 ----------
const projEntries = await fsp.readdir(PROJECTS_DIR, { withFileTypes: true });
let project = null;
let projDir = "";
for (const e of projEntries) {
  if (!e.isDirectory()) continue;
  const cand = path.join(PROJECTS_DIR, e.name, "project.json");
  if (!fs.existsSync(cand)) continue;
  const j = await readJson(cand);
  if (j?.title === "上游") { project = j; projDir = path.join(PROJECTS_DIR, e.name); break; }
}
if (!project) throw new Error("未找到《上游》项目");
console.log(`项目：${project.id}  ${project.title}  章${project.chapters.length} 镜${project.chapters.reduce((n,c)=>n+c.shots.length,0)} 资产${project.assets.length}`);

const report = { images: 0, audio: 0, tailFrames: 0, workflows: 0, videos: 0, notes: [] };

// ---------- 1. 旧档参考图：按角色/场景/道具 id 补成新变体 ----------
// 旧档 id（C01…/S01…/P01…）在新台资产 tags[0]
const assetByOldId = new Map();
for (const a of project.assets) {
  const oldId = a.tags?.find((t) => /^(C|S|P)\d+/.test(t));
  if (oldId) assetByOldId.set(oldId, a);
}

const oldImgFiles = fs.readdirSync(OLD_IMG).filter((n) => /\.(png|jpg|jpeg|webp)$/i.test(n));
// 文件名前缀即旧档 id
for (const file of oldImgFiles) {
  const m = file.match(/^(C\d+|S\d+|P\d+)/);
  if (!m) continue;
  const oldId = m[1];
  const asset = assetByOldId.get(oldId);
  if (!asset) continue;
  const src = path.join(OLD_IMG, file);
  const ext = path.extname(file).toLowerCase();
  const destDir = path.join(projDir, "assets", asset.id);
  await fsp.mkdir(destDir, { recursive: true });
  // 已存在同名（按旧文件名落过）则跳过
  const existing = asset.variants.find((v) => v.note?.includes(file));
  if (existing) continue;
  const variantId = newId("var");
  const fileName = `${variantId}${ext}`;
  await fsp.copyFile(src, path.join(destDir, fileName));
  asset.variants.push({
    id: variantId,
    label: safeName(file.replace(/\.[^.]+$/, "").slice(0, 24), "变体"),
    note: `旧档原图：${file}`,
    source: "upload",
    createdAt: new Date().toISOString(),
    file: fileName,
    url: `/media/${encodeURIComponent(project.id)}/assets/${asset.id}/${encodeURIComponent(fileName)}`
  });
  if (!asset.cover) asset.cover = variantId;
  report.images++;
}

// ---------- 2. 音色 flac 归入对应角色资产目录（新台变体只收图，音频落资产目录留档） ----------
const audioFiles = fs.readdirSync(OLD_IMG).filter((n) => /\.(flac|mp3|wav)$/i.test(n));
for (const file of audioFiles) {
  const m = file.match(/^(C\d+)/);
  if (!m) continue;
  const asset = assetByOldId.get(m[1]);
  if (!asset) continue;
  const destDir = path.join(projDir, "assets", asset.id, "audio");
  await fsp.mkdir(destDir, { recursive: true });
  const dest = path.join(destDir, safeName(file));
  if (!fs.existsSync(dest)) { await fsp.copyFile(path.join(OLD_IMG, file), dest); report.audio++; }
}

// ---------- 3. 尾帧：按集-段归到对应镜头 firstFrame（仅补尚未有首帧的镜头） ----------
const tailDir = path.join(OLD_IMG, "_尾帧");
if (fs.existsSync(tailDir)) {
  for (const file of fs.readdirSync(tailDir).filter((n) => n.endsWith(".png"))) {
    const m = file.match(/^E(\d+)_段(\d+)/);
    if (!m) continue;
    const ep = Number(m[1]); const seg = Number(m[2]);
    const ch = project.chapters[ep - 1];
    const shot = ch?.shots[seg - 1];
    if (!shot) continue;
    const shotDir = path.join(projDir, "shots", shot.id);
    await fsp.mkdir(shotDir, { recursive: true });
    const destName = `tailframe_${safeName(file)}`;
    await fsp.copyFile(path.join(tailDir, file), path.join(shotDir, destName));
    const rel = path.relative(projDir, path.join(shotDir, destName));
    if (!shot.firstFrame) shot.firstFrame = { type: "file", file: rel };
    report.tailFrames++;
  }
}

// ---------- 4. 导入旧档 API 工作流（E01–E08 对应 8 集） ----------
// 新台工作流落 data/workflows/<key>.json + <key>.meta.json
const wfFiles = fs.existsSync(OLD_WF_DIR)
  ? fs.readdirSync(OLD_WF_DIR).filter((n) => n.endsWith(".json"))
  : [];
const importedWf = [];
for (const file of wfFiles) {
  const raw = await readJson(path.join(OLD_WF_DIR, file));
  // 校验 API 格式：含 class_type；拒绝界面版
  const nodes = raw?.prompt && typeof raw.prompt === "object" ? raw.prompt : raw;
  const keys = Object.keys(nodes || {});
  const isApi = keys.length && keys.every((k) => nodes[k] && typeof nodes[k] === "object" && nodes[k].class_type);
  if (!isApi) { report.notes.push(`跳过界面/非API工作流：${file}`); continue; }
  const base = safeName(file.replace(/\.json$/i, ""), "workflow");
  const key = `${base}_${Date.now().toString(36).slice(-4)}`;
  await writeJson(path.join(IMPORTED_WF_DIR, `${key}.json`), nodes);
  // 简化 map：就地探测关键字段
  const map = {};
  const entries = Object.entries(nodes);
  const pNode = entries.find(([, n]) => typeof n.inputs?.prompt === "string" || typeof n.inputs?.text === "string");
  if (pNode) map.prompt = { node: pNode[0], field: typeof pNode[1].inputs?.prompt === "string" ? "prompt" : "text" };
  for (const fld of ["width", "height", "length"]) {
    const hit = entries.find(([, n]) => typeof n.inputs?.[fld] === "number" && n.inputs[fld] > 0);
    if (hit) map[fld] = { node: hit[0], field: fld };
  }
  const img = entries.find(([, n]) => /^LoadImage$/i.test(n.class_type) && typeof n.inputs?.image === "string");
  if (img) map.image = { node: img[0], field: "image" };
  await writeJson(path.join(IMPORTED_WF_DIR, `${key}.meta.json`), {
    name: base, map, nodeCount: keys.length, note: "旧档《上游》导入"
  });
  importedWf.push({ key, name: base, nodes: keys.length });
  report.workflows++;
}

// ---------- 5. 成片/分段视频归档到项目 output/旧档素材（无法按新 45 段一一对应的不写回镜头） ----------
const videoDir = path.join(projDir, "output", "旧档视频");
await fsp.mkdir(videoDir, { recursive: true });
const collectVideos = async (srcDir, label) => {
  if (!fs.existsSync(srcDir)) return;
  for (const f of await fsp.readdir(srcDir, { withFileTypes: true })) {
    const full = path.join(srcDir, f.name);
    if (f.isDirectory()) { await collectVideos(full, path.join(label, f.name)); continue; }
    if (!/\.(mp4|webm|mov)$/i.test(f.name)) continue;
    const dest = path.join(videoDir, label, safeName(f.name));
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    if (!fs.existsSync(dest)) { await fsp.copyFile(full, dest); report.videos++; }
  }
};
await collectVideos(path.join(OLD_DIR, "输出"), "旧档输出");
if (fs.existsSync(REDO_DIR)) await collectVideos(REDO_DIR, "ComfyUI重做");

// ---------- 落盘项目 ----------
project.updatedAt = new Date().toISOString();
await writeJson(path.join(projDir, "project.json"), project);

console.log(JSON.stringify({ ok: true, projectId: project.id, report, importedWf: importedWf.length, notes: report.notes }, null, 2));
