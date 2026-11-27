// 一次性迁移脚本：把旧工作台 D:\duanju\上游 的《上游》项目导入新工作台 data/。
// 口径：
//  - 8 集 = 8 章；每集 H3 提示词 md 里的【段NN】= 一个镜头，段正文整段作为提示词。
//  - 角色/场景/道具三类资产，参考图复制进项目 assets/<aid>/，封面指向母版变体。
//  - 旧 json 里的角色一致性描述（anchor/prompt/voiceDesc）拼进 desc，供分镜 @资产名 展开。
//  - 不改动任何剧情、台词、镜头内容；只做结构与文件搬运。
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const OLD_DIR = "D:\\duanju\\上游";
const OLD_IMG = path.join(OLD_DIR, "图片");
const DATA_DIR = path.join(ROOT, "data");
const PROJECTS_DIR = path.join(DATA_DIR, "projects");

const newId = (prefix) =>
  `${prefix}_${Date.now().toString(36)}${crypto.randomBytes(3).toString("hex")}`;

const safeName = (name, fallback = "file") =>
  String(name || "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim() || fallback;

const readJson = async (file) =>
  JSON.parse((await fsp.readFile(file, "utf8")).replace(/^\uFEFF/, ""));

// ---------- 1. 读旧项目 ----------
const old = await readJson(path.join(OLD_DIR, "上游_项目.json"));
const now = new Date().toISOString();

// 旧资产按 id 建索引
const oldAssets = [];
for (const c of old.assets.characters || []) oldAssets.push({ type: "character", ...c });
for (const s of old.assets.scenes || []) oldAssets.push({ type: "scene", ...s });
for (const p of old.assets.props || []) oldAssets.push({ type: "prop", ...p });

// 参考图回退链：imgFile -> ref -> refAll；文件名缺失时在图片目录里按 id 前缀找可用 png
function resolveImageFile(asset) {
  const candidates = [asset.imgFile, asset.ref, ...(asset.refAll || [])].filter(Boolean);
  for (const name of candidates) {
    if (fs.existsSync(path.join(OLD_IMG, name))) return name;
  }
  const prefix = `${asset.id}_`;
  const hit = fs.readdirSync(OLD_IMG).find((n) => n.startsWith(prefix) && n.toLowerCase().endsWith(".png"));
  return hit || "";
}

// ---------- 2. 组装新项目 ----------
const project = {
  version: 1,
  id: newId("proj"),
  title: old.spec?.title || old.name || "上游",
  intro: [
    old.spec?.genre ? `类型：${old.spec.genre}` : "",
    old.spec?.tone || "",
    old.realism ? `写实基准：${old.realism}` : "",
    old.canon ? `红线：${old.canon}` : ""
  ].filter(Boolean).join("\n"),
  aspect: old.spec?.ratio || "9:16",
  createdAt: now,
  updatedAt: now,
  workflows: { preview: "pi-h3-dwd-4step", production: "" },
  chapters: [],
  assets: []
};

const projDir = path.join(PROJECTS_DIR, project.id);
await fsp.mkdir(projDir, { recursive: true });

// ---------- 3. 资产：复制图 + 写变体 ----------
const assetIdMap = new Map(); // 旧 id -> 新 asset
for (const a of oldAssets) {
  const assetId = newId("ast");
  assetIdMap.set(a.id, assetId);

  // 一致性描述：身份/锚点/音色/防修过头 prompt
  const descParts = [];
  if (a.role) descParts.push(`身份：${a.role}`);
  if (a.anchor) descParts.push(a.anchor);
  if (a.voiceDesc) descParts.push(`音色：${a.voiceDesc}`);
  if (a.prompt) descParts.push(a.prompt);
  const desc = descParts.join("\n");

  const asset = {
    id: assetId,
    type: a.type,
    name: a.name,
    desc,
    tags: [a.id, ...(a.role ? [a.role] : [])].filter(Boolean),
    cover: "",
    variants: [],
    createdAt: now
  };

  const imgFile = resolveImageFile(a);
  if (imgFile) {
    const src = path.join(OLD_IMG, imgFile);
    const ext = path.extname(imgFile).toLowerCase() || ".png";
    const variantId = newId("var");
    const fileName = `${variantId}${ext}`;
    const destDir = path.join(projDir, "assets", assetId);
    await fsp.mkdir(destDir, { recursive: true });
    await fsp.copyFile(src, path.join(destDir, fileName));
    asset.variants.push({
      id: variantId,
      label: "母版",
      note: `旧档原图：${imgFile}`,
      source: "upload",
      createdAt: now,
      file: fileName,
      url: `/media/${encodeURIComponent(project.id)}/assets/${assetId}/${encodeURIComponent(fileName)}`
    });
    asset.cover = variantId;
  }

  project.assets.push(asset);
}

// ---------- 4. 章节 / 镜头：解析 8 个 H3 提示词 md ----------
// 段块以 ═══ 分隔，段头形如 【段01】标题（12s · 3镜 · 有台词）
const SEG_HEAD = /^【段\s*(\d+)】([^\n（(]*)(?:[（(]([^\n）)]*)[）)])?/;
const SEC_SPLIT = /\n?════════════════════════════════\n?/;

function parseSeconds(meta) {
  if (!meta) return 124;
  const m = meta.match(/(\d+)\s*s/i);
  if (!m) return 124;
  const sec = Number(m[1]);
  // 新工作台 length 字段按帧数存（旧示例 124 ≈ 5.17s @24fps）；这里按 24fps 换算，上限不卡死
  const frames = Math.round(sec * 24);
  return frames || 124;
}

const episodeFiles = (old.files?.h3 || []).map((f) => path.join(OLD_DIR, f));
let shotNo = 0;

for (const ep of old.episodes || []) {
  const epFile = episodeFiles.find((f) => path.basename(f) === ep.source) ||
    episodeFiles.find((f) => path.basename(f).startsWith(ep.id + "_"));
  const chapter = {
    id: newId("ch"),
    title: ep.title || ep.id,
    shots: []
  };

  let segments = [];
  if (epFile && fs.existsSync(epFile)) {
    const text = (await fsp.readFile(epFile, "utf8")).replace(/^\uFEFF/, "");
    const blocks = text.split(SEC_SPLIT).map((b) => b.trim()).filter(Boolean);
    for (const block of blocks) {
      const lines = block.split("\n");
      const headLine = lines.find((l) => SEG_HEAD.test(l)) || lines[0];
      const m = headLine.match(SEG_HEAD);
      if (!m) continue;
      const segNo = m[1];
      const segTitle = m[2].trim();
      const meta = m[3] || "";
      segments.push({ segNo, segTitle, meta, body: block });
    }
  }

  // 兜底：md 解析不出段块时，用旧 json 里的集脚本表格整集作为一个镜头
  if (segments.length === 0) {
    segments.push({ segNo: "1", segTitle: ep.title, meta: "", body: ep.script || "" });
  }

  for (const seg of segments) {
    shotNo += 1;
    const shot = {
      id: newId("shot"),
      no: chapter.shots.length + 1,
      title: `${ep.id}-${seg.segNo} ${seg.segTitle}`.trim(),
      prompt: seg.body,
      aspect: null,
      length: parseSeconds(seg.meta),
      firstFrame: null,
      from3d: null,
      preview: null,
      final: null,
      createdAt: now,
      updatedAt: now
    };
    chapter.shots.push(shot);
  }

  project.chapters.push(chapter);
}

// ---------- 5. 落盘 ----------
await fsp.mkdir(path.join(PROJECTS_DIR, project.id), { recursive: true });
const projectFile = path.join(projDir, "project.json");
await fsp.writeFile(projectFile, JSON.stringify(project, null, 2), "utf8");

// 统计
const shotCount = project.chapters.reduce((n, c) => n + c.shots.length, 0);
console.log(JSON.stringify({
  ok: true,
  projectId: project.id,
  title: project.title,
  chapters: project.chapters.length,
  shots: shotCount,
  assets: project.assets.length,
  assetsWithImage: project.assets.filter((a) => a.cover).length,
  dir: projDir
}, null, 2));
