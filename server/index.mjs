// 单端口入口：8787 = 前端 + /api + /media + /3d（3D 导演台子应用）。
import express from "express";
import multer from "multer";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import crypto from "node:crypto";
import fsp from "node:fs/promises";
import { spawn } from "node:child_process";
import archiver from "archiver";
import * as store from "./store.mjs";
import { fixUploadName, makeAsset, saveVariantFile } from "./assets.mjs";
import * as assetshelf from "./assetshelf.mjs";
import * as tela from "./tela.mjs";
import * as telaupdate from "./telaupdate.mjs";
import * as appupdate from "./appupdate.mjs";
import * as jobs from "./jobs.mjs";
import * as workflows from "./workflows.mjs";
import * as pictures from "./pictures.mjs";
import * as refplan from "./refplan.mjs";
import * as gen from "./gen.mjs";
import * as edits from "./edits.mjs";
import * as agentdoc from "./agentdoc.mjs";
import * as agentchat from "./agentchat.mjs";
import * as llm from "./llm.mjs";
import * as storyauto from "./storyauto.mjs";
import * as precheck from "./precheck.mjs";
import * as portrait from "./portrait.mjs";
import * as photoviews from "./photoviews.mjs";
import * as cardfour from "./cardfour.mjs";
import * as i2i from "./i2i.mjs";
import * as voicestudio from "./voicestudio.mjs";
import * as cosy from "./cosy.mjs";
import { FFMPEG, extractFrame, extractTail, probeDuration, probeHasAudio, probeSize, runFfmpeg } from "./ffmpeg.mjs";
import { VOICE_AGE_TO_TTS, VOICE_PACE_TO_TTS, VOICE_PITCH_TO_TTS, buildVoiceState, buildVoiceStateForPrompt, voiceStateExtra } from "./voice.mjs";
import { splitByShots } from "./segments.mjs";
import * as tts from "./tts.mjs";
import { renderEdit } from "./edit.mjs";
import * as storyboard from "./storyboard.mjs";
import * as storyline from "./storyline.mjs";
import * as interactive from "./interactive.mjs";
import * as games from "./games.mjs";
import * as skillpack from "./skillpack.mjs";
import { stripCaptionMeta, withNoSubtitleGuard } from "./caption.mjs";

// 现在只剩 tela 一条链路：项目里存的老工作流键一律落回默认，别再让生产直接 400
const TELA_WORKFLOW_KEYS = new Set(["h3-sequence-api", "h3-ref2va-hyperflow"]);
const telaKeyOf = (k) => (TELA_WORKFLOW_KEYS.has(String(k || "")) ? String(k) : "h3-sequence-api");

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "127.0.0.1";
const PROD = process.argv.includes("--prod") || process.env.NODE_ENV === "production";
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 64 * 1024 * 1024 } });
const AUDIO_EXT = new Set([".mp3", ".wav", ".flac", ".m4a", ".aac", ".ogg", ".opus"]);

store.ensureDirs();

const app = express();
app.use(express.json({ limit: "30mb" }));

const wrap = (fn) => (req, res) =>
  Promise.resolve(fn(req, res)).catch((error) => {
    const status = error?.status || 500;
    if (status >= 500) console.error("[api]", req.method, req.url, error);
    res.status(status).json({ ok: false, error: String(error?.message || error), ...(error?.extra || {}) });
  });

/* ---------------- 基础状态 ---------------- */

app.get("/api/precheck", wrap(async (req, res) => {
  const result = await precheck.getCheck({ refresh: req.query.refresh === "1" });
  res.json(result);
}));

app.get("/api/health", wrap(async (_req, res) => {
  res.json({
    ok: true,
    prod: PROD,
    port: PORT,
    dataDir: store.DATA_DIR,
    tela: tela.resolveConfig().base,
    has3d: fs.existsSync(path.join(store.ROOT, "public", "3d", "index.html"))
  });
}));

app.get("/api/tela/status", wrap(async (_req, res) => res.json(await tela.status())));
// 运行配置（采样器缓存 / spectral / 编码器）：serve 的启动参数，改完会停掉旧 daemon
app.get("/api/tela/runtime", wrap(async (_req, res) => res.json({ ok: true, config: tela.runtimeConfig() })));
app.post("/api/tela/runtime", wrap(async (req, res) => res.json({ ok: true, ...(await tela.saveRuntimeConfig(req.body || {})) })));
app.post("/api/tela/free", wrap(async (_req, res) => res.json({ ok: true, result: await tela.free() })));
// tela 更新与模型补齐（后台跑，前端轮询状态）
app.get("/api/tela/update/info", wrap(async (_req, res) => res.json({ ok: true, ...(await telaupdate.info()) })));
app.post("/api/tela/update", wrap(async (_req, res) => res.json({ ok: true, state: telaupdate.startUpdate() })));
app.get("/api/tela/update/status", wrap(async (_req, res) => res.json({ ok: true, state: telaupdate.updateStatus() })));
// 扫描本机（显卡 / tela 构建 / 已有权重），自动匹配并落盘最合适的配置
app.post("/api/tela/scan", wrap(async (_req, res) => res.json({ ok: true, ...(await telaupdate.scanLocal()) })));

// 工作台自身更新：GitHub 最新发布 / 远端仓库 对比本机，再按当前形态更新
app.get("/api/app/update/info", wrap(async (req, res) =>
  res.json({ ok: true, ...(await appupdate.info({ refresh: req.query.refresh === "1" })) })
));
app.post("/api/app/update/download", wrap(async (req, res) =>
  res.json({ ok: true, state: await appupdate.startDownload({ refresh: Boolean(req.body?.refresh) }) })
));
app.get("/api/app/update/status", wrap(async (_req, res) =>
  res.json({ ok: true, state: appupdate.updateStatus(), downloaded: await appupdate.downloaded() })
));
// 拉起下载好的安装包（NSIS 向导），装完重启工作台即可
app.post("/api/app/update/install", wrap(async (_req, res) => res.json({ ok: true, ...(await appupdate.openInstaller()) })));
// 源码版：git 快进拉取 → 补依赖 → 重建前端
app.post("/api/app/update/git", wrap(async (_req, res) => res.json({ ok: true, state: await appupdate.startGitUpdate() })));

/* ---------------- 项目 ---------------- */

app.get("/api/projects", wrap(async (_req, res) => res.json({ ok: true, projects: await store.listProjects() })));

app.post("/api/projects", wrap(async (req, res) => {
  const project = store.emptyProject(req.body || {});
  await store.saveProject(project);
  res.json({ ok: true, project });
}));

app.get("/api/projects/:id", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  // 文件被手动删掉的旧记录顺手丢掉，否则界面会漏掉/空白那些版本
  let changed = await store.pruneMissingMedia(project).catch(() => false);
  // 反过来：磁盘上有视频、记录里没有的，补一条，保证「生成过的片子都能看到」
  if (await adoptOrphanVideos(project).catch(() => false)) changed = true;
  if (changed) await store.saveProject(project);
  res.json({ ok: true, project });
}));

app.patch("/api/projects/:id", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const body = req.body || {};
  // 改项目画幅时，把之前「跟着旧默认走」的镜头放回继承状态，后面的镜头就自动沿用新画幅
  if (body.aspect !== undefined && body.aspect !== project.aspect) {
    for (const chapter of project.chapters) {
      for (const shot of chapter.shots) {
        if (shot.aspect === project.aspect) shot.aspect = null;
      }
    }
  }
  for (const key of ["title", "intro", "aspect", "resolution", "assetsDone"]) {
    if (body[key] !== undefined) project[key] = body[key];
  }
  // workflows 按字段合并：只传 { preview: "x" } 就只改预览槽，不会把生产槽抹掉
  if (body.workflows !== undefined) {
    if (typeof body.workflows !== "object" || body.workflows === null) {
      throw store.httpError(400, "workflows 要是个对象");
    }
    project.workflows = { ...(project.workflows || {}), ...body.workflows };
  }
  res.json({ ok: true, project: await store.saveProject(project) });
}));

app.delete("/api/projects/:id", wrap(async (req, res) => {
  await store.deleteProject(req.params.id);
  res.json({ ok: true });
}));

/* ---------------- 章 / 镜头 ---------------- */

app.post("/api/projects/:id/chapters", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const chapter = {
    id: store.newId("ch"),
    title: req.body?.title || `第 ${project.chapters.length + 1} 章`,
    shots: []
  };
  project.chapters.push(chapter);
  await store.saveProject(project);
  res.json({ ok: true, chapter });
}));

app.patch("/api/projects/:id/chapters/:cid", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const chapter = project.chapters.find((c) => c.id === req.params.cid);
  if (!chapter) throw store.httpError(404, "章不存在");
  if (req.body?.title !== undefined) chapter.title = req.body.title;
  await store.saveProject(project);
  res.json({ ok: true, chapter });
}));

app.delete("/api/projects/:id/chapters/:cid", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  project.chapters = project.chapters.filter((c) => c.id !== req.params.cid);
  await store.saveProject(project);
  res.json({ ok: true });
}));

// 重排：前端把整棵树按新顺序交回来（章序 + 每章镜头序，可跨章移动）
app.post("/api/projects/:id/reorder", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const layout = Array.isArray(req.body?.layout) ? req.body.layout : null;
  if (!layout) throw store.httpError(400, "缺少 layout");
  const pool = new Map();
  for (const ch of project.chapters) for (const s of ch.shots) pool.set(s.id, s);
  const used = new Set();
  const chapters = [];
  for (const item of layout) {
    const ch = project.chapters.find((c) => c.id === item?.chapterId);
    if (!ch || chapters.includes(ch)) continue;
    chapters.push(ch);
    const picked = [];
    for (const sid of item.shotIds || []) {
      const s = pool.get(sid);
      if (!s || used.has(sid)) continue;
      used.add(sid);
      picked.push(s);
    }
    // 布局里没提到的本章镜头，按原顺序补在后面，不丢
    for (const s of ch.shots) {
      if (!used.has(s.id)) {
        used.add(s.id);
        picked.push(s);
      }
    }
    ch.shots = picked;
  }
  // 布局里没提到的章，保持原顺序接在后面
  for (const ch of project.chapters) if (!chapters.includes(ch)) chapters.push(ch);
  project.chapters = chapters;
  for (const ch of project.chapters) ch.shots.forEach((s, i) => (s.no = i + 1));
  await store.saveProject(project);
  res.json({ ok: true, project });
}));

function makeShot(index) {
  return {
    id: store.newId("shot"),
    no: index + 1,
    title: `镜头 ${index + 1}`,
    prompt: "",
    aspect: null,
    length: 124,
    firstFrame: null,
    from3d: null,
    preview: null,
    final: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
}

app.post("/api/projects/:id/chapters/:cid/shots", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const chapter = project.chapters.find((c) => c.id === req.params.cid);
  if (!chapter) throw store.httpError(404, "章不存在");
  const shot = makeShot(chapter.shots.length);
  if (req.body?.title) shot.title = req.body.title;
  chapter.shots.push(shot);
  await store.saveProject(project);
  res.json({ ok: true, shot });
}));

app.patch("/api/projects/:id/shots/:sid", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const found = store.findShot(project, req.params.sid);
  if (!found) throw store.httpError(404, "镜头不存在");
  const body = req.body || {};
  const allow = [
    "title",
    "prompt",
    "fields",
    "aspect",
    "length",
    "firstFrame",
    "from3d",
    "preview",
    "previews",
    "segments",
    "final",
    "no",
    "useTail",
    "exportTail",
    "tail",
    "pictureVariants",
    "promptEn",
    "promptEnSrc",
    "useEnglish"
  ];
  const promptChanged = body.prompt !== undefined && String(body.prompt) !== String(found.shot.prompt || "");
  const fieldsChanged = body.fields !== undefined && JSON.stringify(body.fields) !== JSON.stringify(found.shot.fields || {});
  for (const key of allow) {
    if (body[key] !== undefined) found.shot[key] = body[key];
  }
  // 改了提示词但没单独填帧数：让帧数跟着提示词的时间轴走，预览/成品才不会还是旧时长
  if ((promptChanged || fieldsChanged) && body.length === undefined) {
    const sec = storyboard.promptDurationSec(found.shot.prompt, found.shot.fields);
    if (sec > 0) found.shot.length = Math.round(sec * storyboard.FPS);
  }
  // 改过词：用正文重新认一遍图号（保持原文号不动，只换 refPlan）。
  // 不能直接把 refPlan 丢掉——丢了之后只剩文本，模型写的清单又是空的就会瞎猜图。
  if (promptChanged) {
    const base = found.shot.firstFrame || found.shot.useTail ? 1 : 0;
    const pinned = refplan.pinFromPrompt(project, found.shot.prompt, base);
    if (pinned.plan.length) {
      found.shot.refPlan = pinned.plan;
      found.shot.refBase = base;
    } else {
      delete found.shot.refPlan;
      delete found.shot.refBase;
    }
  }
  // 改镜头画幅 = 同时改项目默认画幅：还没单独设过的镜头一起沿用，不用逐个再选
  if (body.aspect !== undefined && body.aspect !== project.aspect) {
    const oldAspect = project.aspect;
    for (const chapter of project.chapters) {
      for (const shot of chapter.shots) {
        if (shot.id !== found.shot.id && shot.aspect === oldAspect) shot.aspect = null;
      }
    }
    project.aspect = body.aspect;
  }
  found.shot.updatedAt = new Date().toISOString();
  await store.saveProject(project);
  res.json({ ok: true, shot: found.shot });
}));

app.delete("/api/projects/:id/shots/:sid", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  for (const chapter of project.chapters) {
    chapter.shots = chapter.shots.filter((s) => s.id !== req.params.sid);
  }
  await store.saveProject(project);
  // 镜头目录（预览/成品/尾帧/机位截图）一起清掉，不留死文件
  await fsp.rm(store.shotDir(project.id, req.params.sid), { recursive: true, force: true }).catch(() => {});
  res.json({ ok: true });
}));

app.post("/api/projects/:id/shots/:sid/duplicate", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const found = store.findShot(project, req.params.sid);
  if (!found) throw store.httpError(404, "镜头不存在");
  const copy = JSON.parse(JSON.stringify(found.shot));
  copy.id = store.newId("shot");
  copy.title = `${found.shot.title} 副本`;
  copy.preview = null;
  copy.final = null;
  copy.createdAt = new Date().toISOString();
  const index = found.chapter.shots.findIndex((s) => s.id === req.params.sid);
  found.chapter.shots.splice(index + 1, 0, copy);
  await store.saveProject(project);
  res.json({ ok: true, shot: copy });
}));

/* 粘贴文本自动切章/切镜 */
const CHAPTER_RE = /^\s*(第\s*[0-9一二三四五六七八九十百]+\s*[章集回]|[0-9]+\s*[、.]\s*|#\s*)/;
const SHOT_RE = /^\s*(镜头\s*\d+|shot\s*\d+|[0-9]+\s*[-－—]\s*|S\d+\b)/i;

app.post("/api/projects/:id/import-script", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const text = String(req.body?.text || "").replace(/\r\n/g, "\n").trim();
  if (!text) throw store.httpError(400, "没有要导入的文本");

  const blocks = text.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
  const chapters = [];
  let current = null;

  for (const block of blocks) {
    const lines = block.split("\n");
    const head = lines[0].trim();
    const isChapter = CHAPTER_RE.test(head) || /第\s*[0-9一二三四五六七八九十百]+\s*[章集回]/.test(head);
    if (isChapter) {
      current = { id: store.newId("ch"), title: head.replace(/^#\s*/, ""), shots: [] };
      chapters.push(current);
      const rest = lines.slice(1).join("\n").trim();
      if (rest) current.shots.push({ ...makeShot(current.shots.length), title: rest.split("\n")[0].slice(0, 40), prompt: rest });
      continue;
    }
    if (!current) {
      current = { id: store.newId("ch"), title: "第 1 章", shots: [] };
      chapters.push(current);
    }
    const isShot = SHOT_RE.test(head) || lines.length > 1;
    if (isShot) {
      // 正文不含「镜头N 标题」这行，否则会被原样送进模型当提示词
      const body = lines.slice(1).join("\n").trim();
      current.shots.push({
        ...makeShot(current.shots.length),
        title: head.replace(SHOT_RE, "").replace(/^[:：\s]+/, "").slice(0, 40) || `镜头 ${current.shots.length + 1}`,
        prompt: body || head
      });
    }
  }

  project.chapters.push(...chapters);
  await store.saveProject(project);
  res.json({ ok: true, project, added: { chapters: chapters.length, shots: chapters.reduce((n, c) => n + c.shots.length, 0) } });
}));

/* ---------------- 01–04：选题 → 大纲 → 剧本 → 审核（四步 skill；生成由 AI 副驾通过 MCP 工具完成） ---------------- */

app.get("/api/projects/:id/story", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  res.json({
    ok: true,
    story: storyline.storyOf(project),
    source: storyline.sourceMeta(project),
    episodeSeconds: storyline.episodeSeconds(project.story?.topic, project.story?.source?.text),
    title: project.title,
    project
  });
}));

app.post("/api/projects/:id/story/apply", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const chapters = await storyline.applyEpisode({ project, number: req.body?.number, replace: Boolean(req.body?.replace) });
  res.json({ ok: true, chapters, project });
}));

/* 手动改本集剧本：场景标题、时长、每行台词/动作逐条编辑后直接落盘，再点「落成章节」 */
app.post("/api/projects/:id/story/episode-save", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const episode = await storyline.updateEpisode({
    project,
    number: req.body?.number,
    scenes: req.body?.scenes
  });
  res.json({ ok: true, episode, project });
}));

/* 重选创作方式：清空选题/大纲/剧本/审核，keepSource=true 时保留已导入原文 */
app.post("/api/projects/:id/story/reset", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const story = await storyline.resetStory({ project, keepSource: req.body?.keepSource !== false });
  res.json({ ok: true, story, project });
}));

/* ---------------- 从剧本创作（导入原文 → 导演大师 pack 技能） ---------------- */

app.post("/api/projects/:id/story/source", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const source = await storyline.importSource({ project, text: req.body?.text, name: req.body?.name });
  res.json({ ok: true, source, project });
}));

app.post("/api/projects/:id/story/topic-save", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const topic = await storyline.saveTopic({ project, topic: req.body?.topic });
  res.json({ ok: true, topic, project });
}));

// 从已导入的原文自动分析选题草稿（交给当前 AI 副驾，只返回草稿不保存）
app.post("/api/projects/:id/story/topic-auto", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const result = await agentchat.analyzeScriptTopic({
    project,
    projectTitle: project.title,
    agentKey: req.body?.agentKey,
    sessionId: req.body?.sessionId
  });
  res.json({ ok: true, ...result });
}));

app.get("/api/projects/:id/story/auto-status", wrap(async (req, res) => {
  res.json({ ok: true, ...storyauto.status(req.params.id) });
}));

app.post("/api/projects/:id/story/auto", wrap(async (req, res) => {
  const result = await storyauto.start({
    projectId: req.params.id,
    agentKey: req.body?.agentKey,
    sessionId: req.body?.sessionId,
    only: req.body?.only,
    fromEpisode: req.body?.fromEpisode
  });
  res.json({ ok: true, ...result });
}));

/* 停止卡住的自动流程 */
app.post("/api/projects/:id/story/auto-stop", wrap(async (req, res) => {
  res.json(storyauto.cancel(req.params.id));
}));

/* ---------------- 技能包仓库（80 个 skill 原文 + 六条链路模板，可改可换绑） ---------------- */

app.get("/api/skills", wrap(async (req, res) => {
  res.json({ ok: true, ...(await skillpack.list()) });
}));

app.get("/api/skills/:group/:key", wrap(async (req, res) => {
  const content = await skillpack.read({ group: req.params.group, key: req.params.key });
  res.json({ ok: true, group: req.params.group, key: req.params.key, content });
}));

app.put("/api/skills/:group/:key", wrap(async (req, res) => {
  const saved = await skillpack.save({ group: req.params.group, key: req.params.key, content: req.body?.content });
  skillpack.clearCache();
  res.json({ ok: true, ...saved });
}));

app.post("/api/skills/bind", wrap(async (req, res) => {
  const bindings = await skillpack.bind({ slot: req.body?.slot, group: req.body?.group, key: req.body?.key });
  skillpack.clearCache();
  res.json({ ok: true, bindings });
}));

/* ---------------- 资产库 / 造型室 ---------------- */

app.post("/api/projects/:id/assets", upload.single("file"), wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const asset = makeAsset(req.body || {});
  const variant = {
    id: store.newId("var"),
    label: req.body?.label || "母版",
    note: "",
    source: "upload",
    createdAt: new Date().toISOString()
  };
  if (req.file) {
    const saved = await saveVariantFile(project.id, asset.id, variant.id, req.file.buffer, req.file.originalname);
    variant.file = saved.fileName;
    variant.url = saved.url;
    asset.cover = variant.id;
  }
  asset.variants.push(variant);
  await store.updateProject(project.id, (fresh) => {
    fresh.assets.push(asset);
  });
  res.json({ ok: true, asset });
}));

/* 从照片建角色：前端逐张出完四视图（photo→face→front→side/back），这里一次性落成角色资产 */
app.post("/api/projects/:id/assets/from-photo", upload.fields([{ name: "photo", maxCount: 1 }]), wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  let items = [];
  try {
    items = JSON.parse(req.body?.files || "[]");
  } catch {
    items = [];
  }
  if (!Array.isArray(items) || !items.length) throw store.httpError(400, "没有收到生成好的视图");

  const asset = makeAsset({
    type: "character",
    name: String(req.body?.name || "").trim() || "新角色",
    desc: String(req.body?.desc || "")
  });

  const photo = req.files?.photo?.[0];
  if (photo) {
    const variant = { id: store.newId("var"), label: "原照片", note: "", source: "upload", createdAt: new Date().toISOString() };
    const saved = await saveVariantFile(project.id, asset.id, variant.id, photo.buffer, fixUploadName(photo.originalname));
    Object.assign(variant, { file: saved.fileName, url: saved.url });
    asset.variants.push(variant);
  }

  let coverVariant = "";
  for (const item of items) {
    const abs = gen.resolve(item?.file);
    if (!fs.existsSync(abs)) throw store.httpError(400, `生成的图不在了：${item?.file}`);
    const buffer = await fsp.readFile(abs);
    const label = photoviews.VIEW_TITLES[item?.view] || "视图";
    const variant = {
      id: store.newId("var"),
      label,
      note: "",
      source: "tela",
      workflowKey: "photoviews",
      prompt: String(item?.prompt || ""),
      createdAt: new Date().toISOString()
    };
    const saved = await saveVariantFile(project.id, asset.id, variant.id, buffer, `${variant.id}.png`);
    Object.assign(variant, { file: saved.fileName, url: saved.url });
    asset.variants.push(variant);
    if (item?.view === "front") coverVariant = variant.id;
  }
  asset.cover = coverVariant || (asset.variants.find((v) => v.label !== "原照片")?.id || asset.variants[0]?.id || "");

  await store.updateProject(project.id, (fresh) => {
    fresh.assets.push(asset);
  });
  res.json({ ok: true, asset });
}));

/*
 * 造型室：拿这张原图出一张角色卡。
 * 与 /generate（H3 设定图）的区别：身份只认 <Picture 1> 这张原照片，不靠文字描述，所以长得更像本人。
 * layout=three：横排三联（正面去头身体 / 背面去头身体 / 正面脸特写），tela H3 Image，3072×2048 约 28 s；
 * layout=four：2×2 四格（正脸 / 后脑 / 去头身体正背），tela H3 Image，2048×2048 方版约 32 s。
 */
async function makeCardSheet(req, res, layout) {
  const project = await store.loadProject(req.params.id);
  const asset = project.assets.find((a) => a.id === req.params.aid);
  if (!asset) throw store.httpError(404, "资产不存在");

  // 原图：本次上传 > 指定变体 > 封面
  let buffer = req.file?.buffer || null;
  let fileName = fixUploadName(req.file?.originalname || "photo.png");
  if (!buffer) {
    const variantId = req.body?.variantId || req.body?.imageVariantId || asset.cover;
    const variant = asset.variants.find((v) => v.id === variantId) || asset.variants[0];
    if (variant?.file) {
      const abs = store.assetPath(project.id, asset.id, variant.file);
      if (!fs.existsSync(abs)) throw store.httpError(400, "这个变体的图片文件不在了，换一张原图");
      buffer = await fsp.readFile(abs);
      fileName = variant.file;
    }
  }
  if (!buffer) throw store.httpError(400, "这个角色还没有图，先传一张原照片");

  const size = {
    name: asset.name,
    desc: asset.desc || "",
    width: Number(req.body?.width) || undefined,
    height: Number(req.body?.height) || undefined
  };
  const card = layout === "three" ? portrait.buildThreeViewCard(size) : portrait.buildFourViewCard(size);

  // 两种版式都走 tela（H3 Image）
  const seed = Number(req.body?.seed) || portrait.stableSeed(asset.id);
  const steps = Number(req.body?.steps) || undefined;
  const result = await cardfour.runTela({ photo: { buffer, name: fileName }, card, seed, steps });

  const variant = {
    id: store.newId("var"),
    label: layout === "three" ? "三视图 · tela（正/背去头身体+脸特写）" : "四视图 · tela（正脸/后脑/去头正背）",
    note: "",
    source: "tela",
    workflowKey: cardfour.TELA_WORKFLOW_KEY,
    prompt: result.prompt,
    createdAt: new Date().toISOString()
  };
  const bytes = await fsp.readFile(result.abs);
  const saved = await saveVariantFile(project.id, asset.id, variant.id, bytes, `${variant.id}.png`);
  Object.assign(variant, { file: saved.fileName, url: saved.url });
  const latest = await store.updateProject(project.id, (fresh) => {
    const target = (fresh.assets || []).find((a) => a.id === asset.id);
    if (!target) throw store.httpError(404, "资产不存在");
    target.variants.push(variant);
    return target;
  });
  res.json({ ok: true, asset: latest, variant, seconds: result.seconds, bootSec: result.bootSec });
}

app.post("/api/projects/:id/assets/:aid/fourview", upload.single("file"), wrap((req, res) => makeCardSheet(req, res, "four")));
app.post("/api/projects/:id/assets/:aid/cardviews", upload.single("file"), wrap((req, res) => makeCardSheet(req, res, req.body?.layout === "three" ? "three" : "four")));

/*
 * 画布节点：拿某一张变体当参考图做二次创作（图生图），出图后存成同一个资产的新变体，
 * 用 variant.parent 记住它从哪张图延伸出来，画布据此连线。
 */
app.post("/api/projects/:id/assets/:aid/img2img", upload.single("image"), wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const asset = project.assets.find((a) => a.id === req.params.aid);
  if (!asset) throw store.httpError(404, "资产不存在");
  const body = req.body || {};
  const prompt = String(body.prompt || "").trim();
  if (!prompt) throw store.httpError(400, "写一句要把这张图改成什么样");

  const variantId = body.variantId || asset.cover;
  const source = asset.variants.find((v) => v.id === variantId) || asset.variants[0];
  // 前端做「位置延伸」时会先把原图垫到一个更大的画布上再传过来（multipart），
  // 这时参考图用传上来的这张，parent 仍记在原变体上。
  let buffer = null;
  let name = "";
  if (req.file?.buffer) {
    buffer = req.file.buffer;
    name = req.file.originalname || "extend.png";
  } else {
    if (!source?.file) throw store.httpError(400, "这张图还没有文件，先选一张有图的");
    const abs = store.assetPath(project.id, asset.id, source.file);
    if (!fs.existsSync(abs)) throw store.httpError(400, "这张图的文件不在了，换一张");
    buffer = await fsp.readFile(abs);
    name = source.file;
  }

  const result = await i2i.run({
    image: { buffer, name },
    prompt,
    negative: body.negative !== undefined ? String(body.negative) : undefined,
    width: Number(body.width) || undefined,
    height: Number(body.height) || undefined,
    steps: Number(body.steps) || undefined,
    seed: Number(body.seed) || undefined
  });

  const variant = {
    id: store.newId("var"),
    label: String(body.label || "").trim().slice(0, 24) || "图生图",
    note: "",
    source: "tela",
    workflowKey: i2i.WORKFLOW_KEY,
    prompt,
    parent: source?.id || "",
    createdAt: new Date().toISOString()
  };
  const bytes = await fsp.readFile(result.abs);
  const saved = await saveVariantFile(project.id, asset.id, variant.id, bytes, `${variant.id}.png`);
  Object.assign(variant, { file: saved.fileName, url: saved.url });
  const latest = await store.updateProject(project.id, (fresh) => {
    const target = (fresh.assets || []).find((a) => a.id === asset.id);
    if (!target) throw store.httpError(404, "资产不存在");
    target.variants.push(variant);
    return target;
  });
  res.json({ ok: true, asset: latest, variant, seconds: result.seconds });
}));

app.post("/api/projects/:id/assets/:aid/views", upload.single("file"), wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const asset = project.assets.find((a) => a.id === req.params.aid);
  if (!asset) throw store.httpError(404, "资产不存在");

  // 原图：本次上传 > 指定变体 > 封面
  let buffer = req.file?.buffer || null;
  let fileName = fixUploadName(req.file?.originalname || "photo.png");
  if (!buffer) {
    const variantId = req.body?.variantId || req.body?.imageVariantId || asset.cover;
    const variant = asset.variants.find((v) => v.id === variantId) || asset.variants[0];
    if (variant?.file) {
      const abs = store.assetPath(project.id, asset.id, variant.file);
      if (!fs.existsSync(abs)) throw store.httpError(400, "这个变体的图片文件不在了，换一张原图");
      buffer = await fsp.readFile(abs);
      fileName = variant.file;
    }
  }
  if (!buffer) throw store.httpError(400, "这个角色还没有图，先传一张原照片");

  const seed = Number(req.body?.seed) || portrait.stableSeed(asset.id);
  const steps = Number(req.body?.steps) || undefined;
  const photo = { buffer, name: fileName };

  // 四视图也是 tela 出图

  // 特写只用原图；正面用「原图 + 特写」；侧面/背面再各加一张正面
  const face = await photoviews.run({ view: "face", files: { photo }, seed, steps });
  const faceFile = { buffer: await fsp.readFile(face.abs), name: "face.png" };
  const front = await photoviews.run({ view: "front", files: { photo, face: faceFile }, seed, steps });
  const frontFile = { buffer: await fsp.readFile(front.abs), name: "front.png" };
  const rest = await Promise.all(
    ["side", "back"].map((view) => photoviews.run({ view, files: { photo, face: faceFile, front: frontFile }, seed, steps }))
  );
  const results = [face, front, ...rest];

  const LABELS = { face: "四视图·脸部特写", front: "四视图·正面", side: "四视图·侧面", back: "四视图·背面" };
  const made = [];
  for (const item of results) {
    const variant = {
      id: store.newId("var"),
      label: LABELS[item.view] || `四视图·${item.view}`,
      note: "",
      source: "tela",
      workflowKey: "tela-h3-image",
      prompt: String(item.prompt || ""),
      createdAt: new Date().toISOString()
    };
    const bytes = await fsp.readFile(item.abs);
    const saved = await saveVariantFile(project.id, asset.id, variant.id, bytes, `${variant.id}.png`);
    Object.assign(variant, { file: saved.fileName, url: saved.url });
    asset.variants.push(variant);
    made.push(variant);
  }
  const frontVariant = made.find((v) => v.label === LABELS.front);
  const latest = await store.updateProject(project.id, (fresh) => {
    const target = (fresh.assets || []).find((a) => a.id === asset.id);
    if (!target) throw store.httpError(404, "资产不存在");
    target.variants.push(...made);
    if (frontVariant) target.cover = frontVariant.id;
    return target;
  });
  res.json({ ok: true, asset: latest, variants: made, seconds: Math.round(results.reduce((sum, r) => sum + (r.seconds || 0), 0)) });
}));

app.post("/api/projects/:id/assets/:aid/variants", upload.single("file"), wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const asset = project.assets.find((a) => a.id === req.params.aid);
  if (!asset) throw store.httpError(404, "资产不存在");
  if (!req.file) throw store.httpError(400, "没有收到图片文件");
  const variant = {
    id: store.newId("var"),
    label: req.body?.label || "变体",
    note: req.body?.note || "",
    source: req.body?.source || "upload",
    workflowKey: req.body?.workflowKey || "",
    prompt: req.body?.prompt || "",
    createdAt: new Date().toISOString()
  };
  const saved = await saveVariantFile(project.id, asset.id, variant.id, req.file.buffer, req.file.originalname);
  variant.file = saved.fileName;
  variant.url = saved.url;
  const latest = await store.updateProject(project.id, (fresh) => {
    const target = (fresh.assets || []).find((a) => a.id === asset.id);
    if (!target) throw store.httpError(404, "资产不存在");
    target.variants.push(variant);
    if (!target.cover) target.cover = variant.id;
    return target;
  });
  res.json({ ok: true, asset: latest, variant });
}));

/* 复制一张变体：同一份文件再落一份，父图沿用原图（画布右键「复制/粘贴」用） */
app.post("/api/projects/:id/assets/:aid/variants/:vid/duplicate", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const asset = project.assets.find((a) => a.id === req.params.aid);
  if (!asset) throw store.httpError(404, "资产不存在");
  const src = asset.variants.find((v) => v.id === req.params.vid);
  if (!src) throw store.httpError(404, "变体不存在");

  const variant = {
    id: store.newId("var"),
    label: String(req.body?.label || `${src.label || "变体"} 副本`).slice(0, 40),
    note: src.note || "",
    source: "copy",
    workflowKey: src.workflowKey || "",
    prompt: src.prompt || "",
    parent: src.parent,
    createdAt: new Date().toISOString()
  };
  if (src.file) {
    const abs = store.assetPath(project.id, asset.id, src.file);
    const buffer = await fsp.readFile(abs).catch(() => null);
    if (buffer) {
      const saved = await saveVariantFile(project.id, asset.id, variant.id, buffer, src.file);
      variant.file = saved.fileName;
      variant.url = saved.url;
    }
  }
  const latest = await store.updateProject(project.id, (fresh) => {
    const target = (fresh.assets || []).find((a) => a.id === asset.id);
    if (!target) throw store.httpError(404, "资产不存在");
    target.variants.push(variant);
    return target;
  });
  res.json({ ok: true, asset: latest, variant });
}));

app.post("/api/projects/:id/assets/:aid/variants/:vid/capture", express.json({ limit: "40mb" }), wrap(async (req, res) => {
  const latest = await store.updateProject(req.params.id, (fresh) => {
    const asset = fresh.assets.find((a) => a.id === req.params.aid);
    if (!asset) throw store.httpError(404, "资产不存在");
    const variant = asset.variants.find((v) => v.id === req.params.vid);
    if (!variant) throw store.httpError(404, "变体不存在");
    if (req.body?.cover) asset.cover = variant.id;
    if (req.body?.label) variant.label = req.body.label;
    if (req.body?.desc !== undefined) asset.desc = req.body.desc;
    return asset;
  });
  res.json({ ok: true, asset: latest });
}));

/** 角色造型室：拿资产里的一张图出一张角色卡（三视图 / 四视图），一律走 tela。 */
app.post("/api/projects/:id/assets/:aid/generate", upload.single("file"), wrap((req, res) =>
  makeCardSheet(req, res, (req.body?.layout || req.body?.views) === "three" ? "three" : "four")
));

/* 造型室：看一眼这次会送进去的提示词（不跑任务） */
app.get("/api/projects/:id/assets/:aid/sheet", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const asset = project.assets.find((a) => a.id === req.params.aid);
  if (!asset) throw store.httpError(404, "资产不存在");
  const views = String(req.query.views || asset.views || "four");
  const stateJson = portrait.buildSheetState({
    views,
    name: asset.name,
  });
  const state = JSON.parse(stateJson);
  res.json({
    ok: true,
    views: state.views,
    prompt: state.view_prompts[state.views[0]] || "",
    stateJson,
  });
}));

/* 试音：按角色的音色描述合成一句样音，存进该资产的声音素材库
 * engine：voicestudio = 直接调机上的 VoiceStudio 服务（音色用它建的档案，默认）；
 *         cosy = 本机 CosyVoice3-0.5B（借 VoiceStudio 的权重，自己拉 sidecar）；
 *         spark = 本机 Spark-TTS（按四个档位造声线）。
 * 不传 engine 时按可用性挑：VoiceStudio 开着就用它，其次 CosyVoice，最后 Spark。 */
app.post("/api/projects/:id/assets/:aid/sound", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const asset = project.assets.find((a) => a.id === req.params.aid);
  if (!asset) throw store.httpError(404, "资产不存在");
  const text = String(req.body?.text || "").trim();
  if (!text) throw store.httpError(400, "样音台词不能为空");

  const voice = asset.voice || {};
  const baseLabel = String(req.body?.label || text.slice(0, 12));
  const wanted = String(req.body?.engine || "").trim().toLowerCase();
  const count = Math.max(1, Math.min(4, Number(req.body?.count) || 3));
  const PACE_SPEED = { slow: 0.9, natural: 1, fast: 1.12 };

  // 选引擎：显式指定的照做；没指定就看谁在线
  let engine = ["spark", "cosy", "voicestudio"].includes(wanted) ? wanted : "";
  if (!engine) {
    const vs = await voicestudio.status().catch(() => ({ ok: false }));
    if (vs.ok) {
      engine = "voicestudio";
    } else {
      const cs = await cosy.status().catch(() => ({ ok: false }));
      engine = cs.ok ? "cosy" : "spark";
    }
  }
  if (engine === "voicestudio") {
    const vs = await voicestudio.status().catch((error) => ({ ok: false, error: String(error?.message || error) }));
    if (!vs.ok) {
      throw store.httpError(400, `VoiceStudio 服务没连上（${vs.baseUrl || "127.0.0.1:3900"}）：先把它打开，或把引擎换成 CosyVoice / SparkTTS`);
    }
  }
  if (engine === "cosy") {
    const status = await cosy.status().catch((error) => ({ ok: false, log: [String(error?.message || error)] }));
    if (!status.ok) {
      throw store.httpError(400, `CosyVoice 不可用（python=${status.python ? "有" : "缺"}，权重=${status.weights ? "有" : "缺"}），可改用 VoiceStudio 或 SparkTTS`);
    }
  }

  // VoiceStudio 用它的音色档案；资产上记住选过哪个音色，下次默认还用它
  const vsVoice = String(req.body?.voice || voice.vsVoice || "").trim() || "default";

  // 已绑定音色就只出一条；没绑定则一次给 1–4 条候选
  const picks = engine === "voicestudio"
    ? Array.from({ length: count }, (_, i) => ({ id: `vs-${i + 1}`, label: `版本 ${i + 1}`, seed: i + 1 }))
    : engine === "cosy"
      ? cosy.candidates(voice, voice.tts?.engine === "cosy" ? 1 : count)
      : (voice.tts ? [tts.resolve(voice)] : tts.candidates(voice, count));

  // CosyVoice 走克隆：资产上已设参考音就拿那段 wav 垫音色；
  // 没设就按性别/年龄/音高造一段底声（Spark 现造，缓存复用），不再一律用女声示例音。
  const refName = String(voice.referenceFile || "").trim();
  const ownRef = engine === "cosy" && refName ? store.assetPath(project.id, asset.id, refName) : "";
  let refAudio = "";
  let refSource = "";
  let baseKey = "";
  if (engine === "cosy") {
    if (ownRef && fs.existsSync(ownRef)) {
      refAudio = ownRef;
      refSource = "reference";
    } else {
      const base = await cosy.ensureBaseRef(voice);
      refAudio = base.path;
      baseKey = base.key;
      refSource = base.fallback ? "default-clip" : "base";
    }
  }

  const created = [];
  // VoiceStudio 没选具体音色档案时，按 性别/年龄/音高/描述 做声音设计。
  // 以前这里只发 voice:"default"，于是不管资产上设的是男声还是老年，出的都是引擎自带的女声示例音。
  const vsInstruct =
    engine === "voicestudio" && (!vsVoice || vsVoice === "default")
      ? await voicestudio.designInstruct(voice).catch(() => "")
      : "";
  for (const pick of picks) {
    const soundId = store.newId("snd");
    const absPath = store.assetPath(project.id, asset.id, `${soundId}.wav`);
    let bytes = 0;
    let seconds = 0;
    if (engine === "voicestudio") {
      const out = await voicestudio.speak({
        text,
        voice: vsVoice,
        instruct: vsInstruct,
        speed: PACE_SPEED[voice.pace] || 1,
        seed: pick.seed,
        outPath: absPath
      });
      bytes = out.bytes;
      seconds = out.sec;
    } else if (engine === "cosy") {
      const out = await cosy.speak({
        text,
        refAudio: refAudio && fs.existsSync(refAudio) ? refAudio : undefined,
        instruct: pick.instruct,
        speed: pick.speed,
        seed: pick.seed,
        outPath: absPath
      });
      bytes = (await fsp.stat(absPath)).size;
      seconds = Number(out.sec) || 0;
    } else {
      const out = await tts.synth({ text, voice, pick, outPath: absPath });
      bytes = out.bytes;
      seconds = out.seconds;
    }
    asset.sounds = asset.sounds || [];
    const entry = {
      id: soundId,
      label: picks.length > 1 ? `${baseLabel} · ${pick.label}` : baseLabel,
      text,
      source: engine === "voicestudio" ? voicestudio.SOURCE : engine === "cosy" ? "cosyvoice3" : tts.SOURCE,
      engine,
      file: path.basename(absPath),
      url: store.toMediaUrl(project.id, absPath),
      voice: { ...voice },
      tts: engine === "voicestudio"
        ? { engine, voice: vsVoice, instruct: vsInstruct, speed: PACE_SPEED[voice.pace] || 1, seed: pick.seed }
        : engine === "cosy"
          ? { engine: "cosy", instruct: pick.instruct, speed: pick.speed, seed: pick.seed }
          : pick,
      // cloned = 用角色自己的参考音；base = 按档位造的底声；default-clip = 权重自带提示音
      refSource,
      baseVoice: baseKey,
      vsVoice: engine === "voicestudio" ? vsVoice : "",
      cloned: refSource === "reference",
      seed: pick.seed || 0,
      bytes,
      seconds: seconds || 0,
      createdAt: new Date().toISOString()
    };
    created.push(entry);
  }

  await store.updateProject(project.id, (fresh) => {
    const target = fresh.assets.find((a) => a.id === asset.id);
    if (!target) throw store.httpError(404, "资产不存在");
    target.sounds = [...(target.sounds || []), ...created];
    // 记住这个角色在 VoiceStudio 里选的是哪副嗓音
    if (engine === "voicestudio") {
      target.voice = { ...(target.voice || {}), vsVoice };
    }
  });
  // Spark 的权重不必占着显存：卸掉，把卡让给后面的 tela 出片（CosyVoice / VoiceStudio 不动）
  if (engine === "spark") tts.unload();
  res.json({ ok: true, engine, sounds: created, bound: Boolean(voice.tts), candidates: !voice.tts });
}));

/* 绑定试音音色：把选中的那条样音的 {voice, rate, pitch} 固定到资产上 */
app.post("/api/projects/:id/assets/:aid/voice/bind", wrap(async (req, res) => {
  const soundId = String(req.body?.soundId || "");
  const ttsPicked = await store.updateProject(req.params.id, (fresh) => {
    const asset = fresh.assets.find((a) => a.id === req.params.aid);
    if (!asset) throw store.httpError(404, "资产不存在");
    const sound = (asset.sounds || []).find((s) => s.id === soundId);
    if (!sound || !sound.tts) throw store.httpError(404, "这条样音不存在，或不是本地试音合成的");
    asset.voice = { ...(asset.voice || {}), tts: sound.tts };
    return asset.voice.tts;
  });
  res.json({ ok: true, tts: ttsPicked });
}));

/* 上传自己的声音当参考音色：存进资产，出片时直接做音色克隆 */
app.post("/api/projects/:id/assets/:aid/voice", upload.single("file"), wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const asset = project.assets.find((a) => a.id === req.params.aid);
  if (!asset) throw store.httpError(404, "资产不存在");
  if (!req.file) throw store.httpError(400, "没收到音频文件");

  const original = fixUploadName(req.file.originalname || "voice");
  const ext = (original.match(/\.[a-z0-9]+$/i) || [""])[0].toLowerCase();
  if (!AUDIO_EXT.has(ext)) {
    throw store.httpError(400, `只支持 ${[...AUDIO_EXT].join(" / ")} 这些音频格式`);
  }

  const soundId = store.newId("snd");
  const fileName = `${soundId}${ext}`;
  const abs = store.assetPath(project.id, asset.id, fileName);
  await fsp.mkdir(path.dirname(abs), { recursive: true });
  await fsp.writeFile(abs, req.file.buffer);

  // 参考音就是本机这个文件本身：tela 出片时按路径读它
  const seconds = await probeDuration(abs);
  const label = original.replace(/\.[a-z0-9]+$/i, "").slice(0, 40) || "上传的声音";

  const sound = {
    id: soundId,
    label,
    text: "",
    source: "upload",
    file: fileName,
    url: store.toMediaUrl(project.id, abs),
    bytes: req.file.size,
    seconds: seconds || 0,
    workflowKey: "",
    seed: 0,
    createdAt: new Date().toISOString()
  };
  const latest = await store.updateProject(project.id, (fresh) => {
    const target = fresh.assets.find((a) => a.id === asset.id);
    if (!target) throw store.httpError(404, "资产不存在");
    target.voice = {
      ...(target.voice || {}),
      referenceSoundId: soundId,
      referenceFile: fileName,
      referenceDuration: seconds ? Math.min(30, Math.max(1, Math.round(seconds * 10) / 10)) : 8,
      referenceStart: 0
    };
    target.sounds = [sound, ...(target.sounds || [])];
    return target;
  });
  res.json({ ok: true, asset: latest, sound, seconds });
}));

/* 把某段样音设为这个角色的参考音色：出片时写进 H3 的 voice_state.reference */
app.post("/api/projects/:id/assets/:aid/sounds/:sid/reference", wrap(async (req, res) => {
  const latest = await store.updateProject(req.params.id, (fresh) => {
    const asset = fresh.assets.find((a) => a.id === req.params.aid);
    if (!asset) throw store.httpError(404, "资产不存在");
    const sound = (asset.sounds || []).find((s) => s.id === req.params.sid);
    if (!sound) throw store.httpError(404, "这段样音不存在");
    const abs = store.assetPath(fresh.id, asset.id, sound.file);
    if (!fs.existsSync(abs)) throw store.httpError(404, "样音文件已不在磁盘上");
    asset.voice = { ...(asset.voice || {}), referenceSoundId: sound.id, referenceFile: sound.file };
    return asset;
  });
  res.json({ ok: true, asset: latest });
}));

/* 取消参考音色，回到只用文字描述 */
app.delete("/api/projects/:id/assets/:aid/sounds/:sid/reference", wrap(async (req, res) => {
  const latest = await store.updateProject(req.params.id, (fresh) => {
    const asset = fresh.assets.find((a) => a.id === req.params.aid);
    if (!asset) throw store.httpError(404, "资产不存在");
    asset.voice = { ...(asset.voice || {}), referenceSoundId: "", referenceFile: "" };
    return asset;
  });
  res.json({ ok: true, asset: latest });
}));

app.delete("/api/projects/:id/assets/:aid/sounds/:sid", wrap(async (req, res) => {
  const latest = await store.updateProject(req.params.id, async (fresh) => {
    const asset = fresh.assets.find((a) => a.id === req.params.aid);
    if (!asset) throw store.httpError(404, "资产不存在");
    const sound = (asset.sounds || []).find((s) => s.id === req.params.sid);
    asset.sounds = (asset.sounds || []).filter((s) => s.id !== req.params.sid);
    if (sound?.file) {
      await fsp.rm(store.assetPath(fresh.id, asset.id, sound.file), { force: true }).catch(() => {});
    }
    return asset;
  });
  res.json({ ok: true, asset: latest });
}));

app.patch("/api/projects/:id/assets/:aid", wrap(async (req, res) => {
  const body = req.body || {};
  const latest = await store.updateProject(req.params.id, (fresh) => {
    const asset = fresh.assets.find((a) => a.id === req.params.aid);
    if (!asset) throw store.httpError(404, "资产不存在");
    for (const key of ["name", "desc", "type", "cover", "tags", "voice", "canvas", "prompt", "locked", "sex"]) {
      if (body[key] !== undefined) asset[key] = body[key];
    }
    // 角色卡口径：直接出横向三联三视图（右格头肩特写），写入时强制补回
    if (asset.type === "character" && body.prompt !== undefined) {
      asset.prompt = games.ensureCharacterCard(asset.prompt);
      asset.aspect = "3:2";
    }
    return asset;
  });
  res.json({ ok: true, asset: latest });
}));

app.delete("/api/projects/:id/assets/:aid", wrap(async (req, res) => {
  await store.updateProject(req.params.id, async (fresh) => {
    fresh.assets = fresh.assets.filter((a) => a.id !== req.params.aid);
    await fsp.rm(path.dirname(store.assetPath(fresh.id, req.params.aid, "x")), { recursive: true, force: true });
  });
  res.json({ ok: true });
}));

/* 资产库「定妆 · 人设卡」：待出图清单 / 单条出图 / 复制资产（分析/补全由 AI 副驾通过 MCP 工具完成） */

app.get("/api/projects/:id/assets/pending", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const list = assetshelf.pending({ project });
  res.json({ ok: true, pending: list.map((a) => ({ id: a.id, name: a.name, type: a.type })) });
}));

app.post("/api/projects/:id/assets/:aid/card", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const asset = project.assets.find((a) => a.id === req.params.aid);
  if (!asset) throw store.httpError(404, "资产不存在");
  const result = await assetshelf.makeCard({ project, asset, style: typeof req.body?.style === "string" ? req.body.style : undefined });
  res.json({ ok: true, asset: result.asset, variant: result.variant, seconds: result.seconds });
}));

app.post("/api/projects/:id/assets/:aid/duplicate", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const asset = await assetshelf.duplicate({ project, assetId: req.params.aid });
  res.json({ ok: true, asset });
}));

app.delete("/api/projects/:id/assets/:aid/variants/:vid", wrap(async (req, res) => {
  const latest = await store.updateProject(req.params.id, async (fresh) => {
    const asset = fresh.assets.find((a) => a.id === req.params.aid);
    if (!asset) throw store.httpError(404, "资产不存在");
    const variant = (asset.variants || []).find((v) => v.id === req.params.vid);
    asset.variants = (asset.variants || []).filter((v) => v.id !== req.params.vid);
    if (variant?.file) {
      await fsp.rm(store.assetPath(fresh.id, asset.id, variant.file), { force: true }).catch(() => {});
    }
    if (asset.cover === req.params.vid) asset.cover = asset.variants[0]?.id || "";
    return asset;
  });
  res.json({ ok: true, asset: latest });
}));

/* ---------------- 工作流 ---------------- */

app.get("/api/workflows", wrap(async (_req, res) => res.json({ ok: true, workflows: await workflows.listWorkflows() })));

app.get("/api/workflows/:key", wrap(async (req, res) => {
  const wf = await workflows.loadWorkflow(req.params.key);
  // 造型类工作流：把节点里预置的 state_json 带出去，前端可直接当模板改
  const sheet = {};
  const loadImages = [];
  for (const [id, node] of Object.entries(wf.api)) {
    if (typeof node?.inputs?.state_json === "string") sheet[id] = node.inputs.state_json;
    if (/LoadImage/i.test(String(node?.class_type || ""))) loadImages.push(id);
  }
  res.json({
    ok: true,
    workflow: {
      key: wf.key,
      map: wf.map,
      meta: wf.meta,
      nodes: Object.keys(wf.api).length,
      sheet,
      loadImages,
      candidates: workflows.listCandidates(wf.api)
    }
  });
}));

app.post("/api/workflows", upload.single("file"), wrap(async (req, res) => {
  let raw = req.body?.json;
  let fileName = req.body?.name || "workflow";
  if (req.file) {
    raw = req.file.buffer.toString("utf8");
    fileName = req.file.originalname;
  }
  if (!raw) throw store.httpError(400, "请上传 API 格式工作流 json");
  let parsed;
  try {
    parsed = JSON.parse(typeof raw === "string" ? raw : JSON.stringify(raw));
  } catch {
    throw store.httpError(400, "JSON 解析失败");
  }
  const imported = await workflows.importWorkflow(parsed, fileName);
  res.json({ ok: true, workflow: imported });
}));

app.patch("/api/workflows/:key", wrap(async (req, res) => {
  res.json({ ok: true, meta: await workflows.saveWorkflowMeta(req.params.key, req.body || {}) });
}));

/* ---------------- 预览 / 生产 ---------------- */

const DIMS = {
  "16:9": { width: 1344, height: 768 },
  "9:16": { width: 768, height: 1344 },
  "1:1": { width: 1024, height: 1024 },
  "4:3": { width: 1152, height: 864 }
};

export function expandPrompt(project, text) {
  return String(text || "").replace(/@([\u4e00-\u9fa5A-Za-z0-9_\-]+)/g, (whole, name) => {
    const asset = (project.assets || []).find((a) => a.name === name);
    if (!asset) return whole;
    const desc = String(asset.desc || "").trim();
    return desc ? `${asset.name}：${desc}` : asset.name;
  });
}

/* 音色相关的拼装逻辑在 server/voice.mjs */

/** 本镜提示词里点名的参考图 → 资产图片（ref2va 那些槽要的东西），同时把图号重排成 1..K */
/**
 * 磁盘上有视频、但记录里没有的，补成一条记录（旧版本 / 手动塞进去的片子 / 记录丢过的情况）。
 * 否则分镜台只显示「记录里有的那几版」，用户会觉得「生成过的视频没全显示出来」。
 */
async function adoptOrphanVideos(project) {
  const fsp = await import("node:fs/promises");
  const path = await import("node:path");
  let changed = false;
  for (const chapter of project.chapters || []) {
    for (const shot of chapter.shots || []) {
      const dir = store.shotDir(project.id, shot.id);
      const files = (await fsp.readdir(dir).catch(() => [])).filter((f) => f.toLowerCase().endsWith(".mp4"));
      if (!files.length) continue;
      const known = new Set();
      const remember = (rel) => rel && known.add(path.basename(rel));
      remember(shot.preview?.rel);
      remember(shot.final?.rel);
      remember(shot.upscale?.rel);
      remember(shot.faceswap?.rel);
      remember(shot.edit?.result?.rel);
      for (const ref of shot.previews || []) remember(ref.rel);
      for (const seg of shot.segments || []) remember(seg.media?.rel);

      for (const file of files.sort()) {
        if (known.has(file)) continue;
        const abs = path.join(dir, file);
        const stat = await fsp.stat(abs).catch(() => null);
        if (!stat) continue;
        const rel = path.relative(store.projectDir(project.id), abs).split(path.sep).join("/");
        const record = {
          jobId: `adopt-${file.replace(/\.mp4$/i, "")}`,
          rel,
          file,
          workflowKey: "adopted-from-disk",
          at: stat.mtime.toISOString(),
          bytes: stat.size,
          length: Math.round((await probeDuration(abs).catch(() => 0)) * 24) || 0
        };
        if (/^upscale\.mp4$/i.test(file)) {
          shot.upscale = shot.upscale || record;
        } else if (/^faceswap\.mp4$/i.test(file)) {
          shot.faceswap = shot.faceswap || record;
        } else if (/^final\.mp4$/i.test(file)) {
          shot.final = shot.final || record;
        } else if (/^seg-.*\.mp4$/i.test(file)) {
          const segId = file.replace(/^seg-/, "").replace(/\.mp4$/i, "");
          const seg = (shot.segments || []).find((s) => s.id === segId);
          if (seg && !seg.media) seg.media = record;
          else if (!seg) shot.previews = [...(shot.previews || []), record];
        } else {
          shot.previews = [...(shot.previews || []), record];
        }
        changed = true;
      }
    }
  }
  return changed;
}

async function prepareRefs(project, promptText, altText = "", shot = null, base = 0) {
  try {
    // 出词时钉过参考清单的镜头，按当时给的编号取图；delta 是首帧槽位的变化
    const refPlan = Array.isArray(shot?.refPlan) && shot.refPlan.length ? shot.refPlan : null;
    const delta = refPlan ? base - (Number(shot?.refBase) || 0) : 0;
    const pictureVariants = shot?.pictureVariants || null;
    const plan = await pictures.picturePlan(project, promptText, 9, refPlan, delta, pictureVariants);
    let out = plan;
    if (!plan.images.length && altText) {
      // 主稿（例如译成英文的稿子）把「参考图清单」弄丢了：回落到另一版稿子取图，
      // 并把这版稿子里的图号按落下来的映射重排，避免指向错的槽位
      const alt = await pictures.picturePlan(project, altText, 9, refPlan, delta, pictureVariants);
      if (alt.images.length) {
        out = { images: alt.images, mapping: alt.mapping, text: pictures.compactPictureNumbers(plan.text, alt.mapping) };
      }
    }
    return { ...out, text: withRefList(out.text, out.images, usesEnglish(shot)) };
  } catch {
    return { images: [], mapping: new Map(), text: promptText };
  }
}

/**
 * 词里没有图号清单的（老镜头、纯描述型提示词），把这次真正塞进槽位的图写在末尾。
 * 不写的话模型只看到一把图、不知道哪个槽是谁——素材就乱配了。
 */
function withRefList(text, images, english = false) {
  const body = String(text || "");
  if (!images?.length) return body;
  if (/<Picture\s*\d+\s*[=＝]/.test(body) || /图\s*\d+\s*[=＝]/.test(body)) return body;
  const list = images.map((im) => `<Picture ${im.slot}>=${im.name}`).join("；");
  return `${body}\n\n${english ? "[Reference images]" : "【参考图清单】"}\n${list}`;
}

/** 这一镜另一种语言的稿子，用来在主稿丢清单时兜底取参考图 */
function otherShotPrompt(shot) {
  return usesEnglish(shot) ? shot.prompt || "" : shot.promptEn || "";
}

async function firstFrameBuffer(project, shot) {
  const ref = shot.firstFrame;
  if (!ref) return null;
  if (ref.type === "asset") {
    const asset = (project.assets || []).find((a) => a.id === ref.assetId);
    const variant = asset?.variants?.find((v) => v.id === (ref.variantId || asset.cover));
    if (!variant?.file) return null;
    const abs = store.assetPath(project.id, asset.id, variant.file);
    if (!fs.existsSync(abs)) return null;
    return { buffer: await fsp.readFile(abs), name: `${asset.id}.png` };
  }
  if (ref.type === "file" && ref.file) {
    const abs = store.mediaAbsPath(project.id, ref.file);
    if (!fs.existsSync(abs)) return null;
    return { buffer: await fsp.readFile(abs), name: path.basename(abs) };
  }
  return null;
}

/* 尾帧承接：按扁平镜头顺序取上一镜；上一镜拍过尾帧才能「采用」 */
function prevShotOf(project, shotId) {
  const flat = [];
  for (const chapter of project.chapters || []) for (const shot of chapter.shots || []) flat.push(shot);
  const i = flat.findIndex((s) => s.id === shotId);
  return i > 0 ? flat[i - 1] : null;
}

function tailPromptLine(prev, english = false) {
  const name = String(prev?.title || "上一段").trim();
  if (english) {
    return `First-frame continuity: this segment starts from the last frame of the previous segment ("${name}") as <Picture 1>; characters, wardrobe, lighting and space must match it exactly.`;
  }
  return `首帧承接：本段首帧取自上一段「${name}」的尾帧（<Picture 1>），人物、服化、光线与空间需与其完全衔接。`;
}

/** 本镜要投给工作流的文本：勾了英文且已有译文就用英文，否则用中文原文 */
function usesEnglish(shot) {
  return Boolean(shot.useEnglish && String(shot.promptEn || "").trim());
}

/* 字幕清洗逻辑已抽到 ./caption.mjs（用户提示词与工作流内置文本共用同一套规则）。 */
function shotPromptText(project, shot) {
  const english = usesEnglish(shot);
  return withNoSubtitleGuard(stripCaptionMeta(expandPrompt(project, english ? shot.promptEn : shot.prompt)));
}

/** 本镜勾了「采用尾帧」且上一镜真有尾帧文件时才返回图片 */
async function tailFrameBuffer(project, shot) {
  if (!shot.useTail) return null;
  const prev = prevShotOf(project, shot.id);
  const rel = prev?.tail?.rel;
  if (!rel) return null;
  const abs = store.mediaAbsPath(project.id, rel);
  if (!fs.existsSync(abs)) return null;
  return { buffer: await fsp.readFile(abs), name: `tail_${prev.id}.png`, prev };
}

/** 序列型工作流要的整段参数（秒数 / 画幅 / 分辨率 / 音色表） */
function sequenceParams(project, shot, aspect, voiceState) {
  return {
    seconds: Math.min(30, Math.max(0.2, (Number(shot.length) || 124) / 24)),
    aspect,
    resolution: project.resolution || "auto",
    ...(voiceState ? { voiceState } : {})
  };
}

app.post("/api/projects/:id/shots/:sid/preview", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const found = store.findShot(project, req.params.sid);
  if (!found) throw store.httpError(404, "镜头不存在");
  const aspect = found.shot.aspect || project.aspect || "9:16";
  const dims = DIMS[aspect] || DIMS["9:16"];
  const workflowKey = telaKeyOf(project.workflows?.preview || "h3-sequence-api");
  const tail = await tailFrameBuffer(project, found.shot);
  const frame = tail || (await firstFrameBuffer(project, found.shot));
  const promptText = shotPromptText(project, found.shot) + (tail ? `\n\n${tailPromptLine(tail.prev, usesEnglish(found.shot))}` : "");
  const voiceExtra = await voiceStateExtra(workflowKey, project);
  const refs = await prepareRefs(project, promptText, otherShotPrompt(found.shot), found.shot, frame ? 1 : 0);
  const refImages = refs.images;
  const promptWithRefs = refs.text;
  const voiceCast = buildVoiceStateForPrompt(project, promptWithRefs);
  const job = await jobs.enqueue({
    project,
    chapter: found.chapter,
    shot: found.shot,
    kind: "preview",
    workflowKey,
    params: {
      prompt: promptWithRefs,
      width: dims.width,
      height: dims.height,
      length: Number(found.shot.length) || 124,
      // 步数不写死：让工作流自带（2 步档就是 2 步，4 步档就是 4 步）
      prefix: `h3desk/${project.id}/${found.shot.id}/preview`,
      ...sequenceParams(project, found.shot, aspect, voiceCast),
      ...(Object.keys(voiceExtra).length ? { extra: voiceExtra } : {})
    },
    firstFrameBuffer: frame?.buffer,
    firstFrameName: frame?.name,
    refImages,
    // 引擎由 jobs.pickEngine 按工作流定
    engine: req.body?.engine,
    seed: req.body?.seed
  });
  res.json({ ok: true, job, usedTail: Boolean(tail), refCount: refImages.length });
}));

app.post("/api/projects/:id/shots/:sid/produce", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const found = store.findShot(project, req.params.sid);
  if (!found) throw store.httpError(404, "镜头不存在");
  const workflowKey = telaKeyOf(req.body?.workflowKey || project.workflows?.production || "h3-sequence-api");
  if (!workflowKey) throw store.httpError(400, "还没选生产工作流：先去生产台导入并指定");
  const aspect = found.shot.aspect || project.aspect || "9:16";
  const dims = DIMS[aspect] || DIMS["9:16"];
  const frame2 = await firstFrameBuffer(project, found.shot);
  const tail = await tailFrameBuffer(project, found.shot);
  const frame = tail || frame2;
  const promptText = shotPromptText(project, found.shot) + (tail ? `\n\n${tailPromptLine(tail.prev, usesEnglish(found.shot))}` : "");
  const voiceExtra = await voiceStateExtra(workflowKey, project);
  const refs = await prepareRefs(project, promptText, otherShotPrompt(found.shot), found.shot, frame ? 1 : 0);
  const refImages = refs.images;
  const promptWithRefs = refs.text;
  const voiceCast = buildVoiceStateForPrompt(project, promptWithRefs);
  const job = await jobs.enqueue({
    project,
    chapter: found.chapter,
    shot: found.shot,
    kind: "final",
    workflowKey,
    params: {
      prompt: promptWithRefs,
      width: dims.width,
      height: dims.height,
      length: Number(found.shot.length) || 124,
      prefix: `h3desk/${project.id}/${found.shot.id}/final`,
      ...sequenceParams(project, found.shot, aspect, voiceCast),
      ...(Object.keys(voiceExtra).length ? { extra: voiceExtra } : {}),
      ...(req.body?.params || {})
    },
    firstFrameBuffer: frame?.buffer,
    firstFrameName: frame?.name,
    refImages,
    // 引擎由 jobs.pickEngine 按工作流定
    engine: req.body?.engine,
    seed: req.body?.seed
  });
  res.json({ ok: true, job, usedTail: Boolean(tail), refCount: refImages.length });
}));

app.post("/api/projects/:id/chapters/:cid/preview", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const chapter = project.chapters.find((c) => c.id === req.params.cid);
  if (!chapter) throw store.httpError(404, "章不存在");
  const workflowKey = telaKeyOf(req.body?.workflowKey || project.workflows?.preview || "h3-sequence-api");
  const onlyMissing = req.body?.onlyMissing !== false;
  const queued = [];
  for (const shot of chapter.shots) {
    if (onlyMissing && shot.preview?.rel) continue;
    const aspect = shot.aspect || project.aspect || "9:16";
    const dims = DIMS[aspect] || DIMS["9:16"];
    const tail = await tailFrameBuffer(project, shot);
    const frame = tail || (await firstFrameBuffer(project, shot));
    const promptText = shotPromptText(project, shot) + (tail ? `\n\n${tailPromptLine(tail.prev, usesEnglish(shot))}` : "");
    const refs = await prepareRefs(project, promptText, otherShotPrompt(shot), shot, frame ? 1 : 0);
  const refImages = refs.images;
  const promptWithRefs = refs.text;
  const voiceCast = buildVoiceStateForPrompt(project, promptWithRefs);
    queued.push(await jobs.enqueue({
      project,
      chapter,
      shot,
      kind: "preview",
      workflowKey,
      params: {
        prompt: promptWithRefs,
        width: dims.width,
        height: dims.height,
        length: Number(shot.length) || 124,
        prefix: `h3desk/${project.id}/${shot.id}/preview`,
        ...sequenceParams(project, shot, aspect, voiceCast)
      },
      firstFrameBuffer: frame?.buffer,
      firstFrameName: frame?.name,
      refImages,
      // 引擎由 jobs.pickEngine 按工作流定
      engine: req.body?.engine
    }));
  }
  res.json({ ok: true, jobs: queued, skipped: chapter.shots.length - queued.length });
}));

app.post("/api/projects/:id/chapters/:cid/produce", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const chapter = project.chapters.find((c) => c.id === req.params.cid);
  if (!chapter) throw store.httpError(404, "章不存在");
  const workflowKey = telaKeyOf(req.body?.workflowKey || project.workflows?.production || "h3-sequence-api");
  if (!workflowKey) throw store.httpError(400, "还没选生产工作流");
  const queued = [];
  const voiceExtra = await voiceStateExtra(workflowKey, project);
  for (const shot of chapter.shots) {
    if (req.body?.onlyMissing && shot.final?.rel) continue;
    const aspect = shot.aspect || project.aspect || "9:16";
    const dims = DIMS[aspect] || DIMS["9:16"];
    const tail = await tailFrameBuffer(project, shot);
    const frame = tail || (await firstFrameBuffer(project, shot));
    const promptText = shotPromptText(project, shot) + (tail ? `\n\n${tailPromptLine(tail.prev, usesEnglish(shot))}` : "");
    const refs = await prepareRefs(project, promptText, otherShotPrompt(shot), shot, frame ? 1 : 0);
  const refImages = refs.images;
  const promptWithRefs = refs.text;
  const voiceCast = buildVoiceStateForPrompt(project, promptWithRefs);
    queued.push(await jobs.enqueue({
      project,
      chapter,
      shot,
      kind: "final",
      workflowKey,
      params: {
        prompt: promptWithRefs,
        width: dims.width,
        height: dims.height,
        length: Number(shot.length) || 124,
        prefix: `h3desk/${project.id}/${shot.id}/final`,
        ...sequenceParams(project, shot, aspect, voiceCast),
        ...(Object.keys(voiceExtra).length ? { extra: voiceExtra } : {})
      },
      firstFrameBuffer: frame?.buffer,
      firstFrameName: frame?.name,
      refImages,
      // 引擎由 jobs.pickEngine 按工作流定
      engine: req.body?.engine
    }));
  }
  res.json({ ok: true, jobs: queued });
}));

/* ---------------- 3D 台回存 ---------------- */

app.post("/api/projects/:id/shots/:sid/capture", explicitJson(45), wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const found = store.findShot(project, req.params.sid);
  if (!found) throw store.httpError(404, "镜头不存在");
  const { dataUrl, cameraText, scene, cameraName } = req.body || {};
  // 只回存场号（无新截图）时保留上一次的截图，不然分镜台的静帧会被清掉
  let rel = found.shot.from3d?.rel || "";
  if (typeof dataUrl === "string" && dataUrl.startsWith("data:image/")) {
    const base64 = dataUrl.split(",")[1] || "";
    const dir = store.shotDir(project.id, found.shot.id);
    await fsp.mkdir(dir, { recursive: true });
    const abs = path.join(dir, "frame.png");
    await fsp.writeFile(abs, Buffer.from(base64, "base64"));
    rel = path.relative(store.projectDir(project.id), abs);
    found.shot.firstFrame = { type: "file", file: rel };
  }
  found.shot.from3d = {
    rel,
    cameraText: cameraText || "",
    cameraName: cameraName || "",
    scene: scene || null,
    at: new Date().toISOString()
  };
  found.shot.updatedAt = new Date().toISOString();
  await store.saveProject(project);
  res.json({ ok: true, shot: found.shot, frameUrl: rel ? store.toMediaUrl(project.id, path.join(store.projectDir(project.id), rel)) : "" });
}));

app.get("/api/projects/:id/shots/:sid/scene", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const found = store.findShot(project, req.params.sid);
  if (!found) throw store.httpError(404, "镜头不存在");
  res.json({ ok: true, scene: found.shot.from3d?.scene || null });
}));

/** 从已有视频里抽一帧，当这个镜头在 3D 台的背景板。 */
app.post("/api/projects/:id/shots/:sid/background", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const found = store.findShot(project, req.params.sid);
  if (!found) throw store.httpError(404, "镜头不存在");
  const shot = found.shot;

  const wantFinal = req.body?.source === "final";
  const picked = wantFinal ? shot.final || shot.preview : shot.preview || shot.final;
  if (!picked?.rel) throw store.httpError(400, "这个镜头还没有视频，先生成预览");
  const srcAbs = store.mediaAbsPath(project.id, picked.rel);
  if (!fs.existsSync(srcAbs)) throw store.httpError(400, "视频文件不在了，重新生成一次预览");

  const at = Math.max(0, Number(req.body?.at) || 0);
  const dir = store.shotDir(project.id, shot.id);
  await fsp.mkdir(dir, { recursive: true });
  const abs = path.join(dir, "bg_frame.jpg");
  await runFfmpeg(["-y", "-ss", String(at), "-i", srcAbs, "-frames:v", "1", "-q:v", "2", abs]);
  if (!fs.existsSync(abs) || fs.statSync(abs).size === 0) {
    throw store.httpError(500, `这一秒（${at}s）没抽到画面，换个时间点再试`);
  }

  const rel = path.relative(store.projectDir(project.id), abs).split(path.sep).join("/");
  shot.background = { rel, at, source: wantFinal ? "final" : "preview", atAt: new Date().toISOString() };
  shot.updatedAt = new Date().toISOString();
  await store.saveProject(project);
  res.json({ ok: true, shot, background: shot.background, url: store.toMediaUrl(project.id, abs) });
}));

/* 抽尾帧：从本镜的成品（没有就预览）末尾抽一张，供下一镜「首帧承接」 */
app.post("/api/projects/:id/shots/:sid/tail", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const found = store.findShot(project, req.params.sid);
  if (!found) throw store.httpError(404, "镜头不存在");
  const shot = found.shot;
  const wantFinal = req.body?.source === "final" || (!shot.preview?.rel && shot.final?.rel);
  const src = wantFinal ? shot.final?.rel : shot.preview?.rel;
  if (!src) throw store.httpError(400, "这个镜头还没有视频，先生成预览或成品");

  const srcAbs = store.mediaAbsPath(project.id, src);
  if (!fs.existsSync(srcAbs)) throw store.httpError(404, "视频文件不在了");
  const abs = path.join(store.shotDir(project.id, shot.id), "tail.jpg");
  await extractTail(srcAbs, abs);
  if (!fs.existsSync(abs) || fs.statSync(abs).size === 0) throw store.httpError(500, "没抽到尾帧，可能视频太短");

  const rel = path.relative(store.projectDir(project.id), abs).split(path.sep).join("/");
  shot.tail = { rel, source: wantFinal ? "final" : "preview", atAt: new Date().toISOString() };
  shot.updatedAt = new Date().toISOString();
  await store.saveProject(project);
  res.json({ ok: true, shot, tail: shot.tail, url: store.toMediaUrl(project.id, abs) });
}));

app.delete("/api/projects/:id/shots/:sid/tail", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const found = store.findShot(project, req.params.sid);
  if (!found) throw store.httpError(404, "镜头不存在");
  found.shot.tail = null;
  found.shot.useTail = false;
  await store.saveProject(project);
  res.json({ ok: true, shot: found.shot });
}));

/* ---------------- 分段重抽（只重跑某几秒，再拼回整镜） ---------------- */

function segmentsOf(shot) {
  if (!Array.isArray(shot.segments)) shot.segments = [];
  return shot.segments;
}

app.post("/api/projects/:id/shots/:sid/segments", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const found = store.findShot(project, req.params.sid);
  if (!found) throw store.httpError(404, "镜头不存在");
  const segments = segmentsOf(found.shot);
  if (segments.length >= 12) throw store.httpError(400, "一个镜头最多 12 段");
  const seconds = Math.min(30, Math.max(0.5, Number(req.body?.seconds) || 5));
  const from = Math.max(0, Number(req.body?.from) || 0);
  const to = Math.max(from + 0.5, Number(req.body?.to) || from + seconds);
  const segment = {
    id: store.newId("seg"),
    from,
    to,
    seconds: Math.round((to - from) * 10) / 10,
    seed: Number.isInteger(req.body?.seed) ? Number(req.body.seed) : Math.floor(Math.random() * 2 ** 31),
    prompt: String(req.body?.prompt || ""),
    source: req.body?.source === "cut" ? "cut" : "gen",
    media: null,
    at: null
  };
  segments.push(segment);
  found.shot.updatedAt = new Date().toISOString();
  await store.saveProject(project);
  res.json({ ok: true, segment, shot: found.shot });
}));

app.patch("/api/projects/:id/shots/:sid/segments/:segId", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const found = store.findShot(project, req.params.sid);
  if (!found) throw store.httpError(404, "镜头不存在");
  const segment = segmentsOf(found.shot).find((item) => item.id === req.params.segId);
  if (!segment) throw store.httpError(404, "这一段不存在");
  if (req.body?.seconds !== undefined) segment.seconds = Math.min(30, Math.max(0.5, Number(req.body.seconds) || 5));
  if (req.body?.seed !== undefined) segment.seed = Number(req.body.seed) || 0;
  if (req.body?.prompt !== undefined) segment.prompt = String(req.body.prompt);
  if (req.body?.source !== undefined) segment.source = req.body.source === "cut" ? "cut" : "gen";
  if (req.body?.from !== undefined) segment.from = Math.max(0, Number(req.body.from) || 0);
  if (req.body?.to !== undefined) segment.to = Math.max(0.5, Number(req.body.to) || 0);
  // 有起止秒数就以区间为准算时长
  if (segment.from !== undefined && segment.to !== undefined && segment.to > segment.from) {
    segment.seconds = Math.min(30, Math.round((segment.to - segment.from) * 10) / 10);
    if (segment.seconds < 0.5) segment.seconds = 0.5;
  }
  found.shot.updatedAt = new Date().toISOString();
  await store.saveProject(project);
  res.json({ ok: true, segment, shot: found.shot });
}));

app.delete("/api/projects/:id/shots/:sid/segments/:segId", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const found = store.findShot(project, req.params.sid);
  if (!found) throw store.httpError(404, "镜头不存在");
  const segments = segmentsOf(found.shot);
  const index = segments.findIndex((item) => item.id === req.params.segId);
  if (index < 0) throw store.httpError(404, "这一段不存在");
  const [gone] = segments.splice(index, 1);
  const goneAbs = gone?.media?.rel ? store.mediaAbsPath(project.id, gone.media.rel) : "";
  if (goneAbs) await fsp.rm(goneAbs, { force: true }).catch(() => {});
  found.shot.updatedAt = new Date().toISOString();
  await store.saveProject(project);
  res.json({ ok: true, shot: found.shot });
}));

/** 按提示词里的 [Shot N] 时间码自动切段（每段单独一条完整参考模式提示词） */
app.post("/api/projects/:id/shots/:sid/segments/split", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const found = store.findShot(project, req.params.sid);
  if (!found) throw store.httpError(404, "镜头不存在");
  const shot = found.shot;
  const existing = segmentsOf(shot);
  if (existing.length && req.body?.force !== true) {
    throw store.httpError(409, "这个镜头已经有分段了，要按提示词重切就先删掉现有的（或带上 force）");
  }
  // 切段前先洗掉「字幕/caption」元词：切出来的段提示词若带这类词，分段出片时模型会把字画到画面底部
  const plan = splitByShots(stripCaptionMeta(shot.prompt || shot.promptEn || ""));
  if (!plan.segments.length) throw store.httpError(400, plan.reason || "切不出分段");
  shot.segments = plan.segments.map((item) => ({
    id: store.newId("seg"),
    from: item.from,
    to: item.to,
    seconds: item.seconds,
    seed: Math.floor(Math.random() * 2 ** 31),
    prompt: item.prompt,
    label: item.label,
    media: null,
    at: null
  }));
  shot.updatedAt = new Date().toISOString();
  await store.saveProject(project);
  res.json({ ok: true, shot, segments: shot.segments, total: plan.total });
}));

/** 截取段：直接从原片（成品优先，否则预览）按秒数截一段，不跑模型 */
app.post("/api/projects/:id/shots/:sid/segments/:segId/cut", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const found = store.findShot(project, req.params.sid);
  if (!found) throw store.httpError(404, "镜头不存在");
  const segments = segmentsOf(found.shot);
  const segment = segments.find((item) => item.id === req.params.segId);
  if (!segment) throw store.httpError(404, "这一段不存在");
  const wantFinal = req.body?.source === "final" || (!found.shot.preview?.rel && found.shot.final?.rel);
  const src = wantFinal ? found.shot.final?.rel : found.shot.preview?.rel;
  if (!src) throw store.httpError(400, "这个镜头还没有原片（预览或成品），没法截取");
  const srcAbs = store.mediaAbsPath(project.id, src);
  if (!fs.existsSync(srcAbs)) throw store.httpError(404, "原片文件不在了");

  const from = req.body?.from !== undefined ? Math.max(0, Number(req.body.from) || 0) : Math.max(0, Number(segment.from) || 0);
  const seconds = req.body?.seconds !== undefined
    ? Math.min(30, Math.max(0.5, Number(req.body.seconds) || 5))
    : Math.min(30, Math.max(0.5, Number(segment.seconds) || 5));
  segment.source = "cut";
  segment.from = from;
  segment.seconds = seconds;

  const dir = store.shotDir(project.id, found.shot.id);
  await fsp.mkdir(dir, { recursive: true });
  const abs = path.join(dir, `seg-${segment.id}.mp4`);
  try {
    // 先尝试流拷贝（快），不行再重编码（保证切点精确）
    await runFfmpeg(["-y", "-ss", String(from), "-t", String(seconds), "-i", srcAbs, "-c", "copy", abs]);
  } catch {
    await runFfmpeg([
      "-y", "-ss", String(from), "-t", String(seconds), "-i", srcAbs,
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", abs
    ]);
  }
  if (!fs.existsSync(abs) || fs.statSync(abs).size === 0) throw store.httpError(500, "截出来是空的，检查起止秒数");

  const probed = await probeSize(abs).catch(() => ({ width: 0, height: 0 }));
  segment.media = {
    jobId: `cut-${Date.now().toString(36)}`,
    rel: path.relative(store.projectDir(project.id), abs).split(path.sep).join("/"),
    file: path.basename(abs),
    workflowKey: "cut-from-source",
    at: new Date().toISOString(),
    bytes: fs.statSync(abs).size,
    length: Math.round(seconds * (project.fps || 24)),
    width: probed.width || 0,
    height: probed.height || 0
  };
  segment.at = segment.media.at;
  found.shot.updatedAt = new Date().toISOString();
  await store.saveProject(project);
  res.json({ ok: true, shot: found.shot, segment });
}));

/** 分段出片：只跑这一段，用上一段的末帧当本段第一帧锚点，画面才接得上 */
app.post("/api/projects/:id/shots/:sid/segments/:segId/preview", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const found = store.findShot(project, req.params.sid);
  if (!found) throw store.httpError(404, "镜头不存在");
  const segments = segmentsOf(found.shot);
  const index = segments.findIndex((item) => item.id === req.params.segId);
  if (index < 0) throw store.httpError(404, "这一段不存在");
  const segment = segments[index];
  const workflowKey = telaKeyOf(req.body?.workflowKey || project.workflows?.preview || "h3-sequence-api");
  if (!/sequence/i.test(workflowKey)) {
    throw store.httpError(400, `分段出片要用序列工作流（现在是 ${workflowKey}）`);
  }
  const aspect = found.shot.aspect || project.aspect || "9:16";

  // 上一段（或本镜首帧/背景板）的末帧，作为这一段的起始锚点
  let guideFrame = null;
  const prev = index > 0 ? segments[index - 1] : null;
  const prevAbs = prev?.media?.rel ? store.mediaAbsPath(project.id, prev.media.rel) : "";
  if (prevAbs && fs.existsSync(prevAbs)) {
    const guideAbs = path.join(store.shotDir(project.id, found.shot.id), `guide-${segment.id}.jpg`);
    await extractTail(prevAbs, guideAbs);
    if (fs.existsSync(guideAbs)) guideFrame = { buffer: await fsp.readFile(guideAbs), name: `guide_${segment.id}.jpg` };
  }
  if (!guideFrame) {
    const frame = await firstFrameBuffer(project, found.shot);
    if (frame?.buffer) guideFrame = { buffer: frame.buffer, name: frame.name || "guide.png" };
  }

  // 分段提示词可能来自旧数据（未经清洗），这里再兜底洗一次，确保不会把「字幕/caption」画到画面上
  const segRaw = stripCaptionMeta(String(segment.prompt || "").trim());
  const segPrompt = segRaw ? withNoSubtitleGuard(segRaw) : shotPromptText(project, found.shot);
  const refs = await prepareRefs(project, segPrompt, otherShotPrompt(found.shot), found.shot, guideFrame ? 1 : 0);
  const voiceCast = buildVoiceStateForPrompt(project, refs.text);
  const job = await jobs.enqueue({
    project,
    chapter: found.chapter,
    shot: found.shot,
    kind: "segment",
    segmentId: segment.id,
    workflowKey,
    params: {
      prompt: refs.text,
      seconds: Number(segment.seconds) || 5,
      aspect,
      resolution: project.resolution || "auto",
      prefix: `h3desk/${project.id}/${found.shot.id}/seg-${segment.id}`,
      ...(voiceCast ? { voiceState: voiceCast } : {})
    },
    refImages: refs.images,
    guideFrame,
    seed: Number.isInteger(req.body?.seed) ? req.body.seed : segment.seed
  });
  res.json({ ok: true, job, refCount: refs.images.length, guided: Boolean(guideFrame) });
}));

/** 把这一段的时间/种子/提示词覆盖记下来（重抽前改参数用） */
app.get("/api/projects/:id/shots/:sid/segments", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const found = store.findShot(project, req.params.sid);
  if (!found) throw store.httpError(404, "镜头不存在");
  res.json({ ok: true, segments: segmentsOf(found.shot) });
}));

/** 在线替换：把重抽出来的这一段，原位替换回原片，生成一版新的整镜预览 */
app.post("/api/projects/:id/shots/:sid/segments/:segId/replace", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const found = store.findShot(project, req.params.sid);
  if (!found) throw store.httpError(404, "镜头不存在");
  const shot = found.shot;
  const segment = segmentsOf(shot).find((item) => item.id === req.params.segId);
  if (!segment) throw store.httpError(404, "这一段不存在");
  if (!segment.media?.rel) throw store.httpError(400, "这一段还没抽，先抽出来再替换");

  // 原片：默认用当前预览，也可以指定某一版（body.baseJobId）
  const baseList = [shot.preview, ...(Array.isArray(shot.previews) ? shot.previews : [])].filter((item) => item?.rel);
  const base = (req.body?.baseJobId && baseList.find((item) => item.jobId === req.body.baseJobId)) || baseList[0];
  if (!base) throw store.httpError(400, "这个镜头还没有原片，没法在线替换");
  const baseAbs = store.mediaAbsPath(project.id, base.rel);
  if (!fs.existsSync(baseAbs)) throw store.httpError(404, "原片文件不在了");

  const segAbs = store.mediaAbsPath(project.id, segment.media.rel);
  if (!fs.existsSync(segAbs)) throw store.httpError(404, "这一段视频文件不在了");

  const total = await probeDuration(baseAbs).catch(() => 0);
  const from = Math.max(0, Number(segment.from) || 0);
  const to = Number(segment.to) > from ? Number(segment.to) : from + (Number(segment.seconds) || 5);
  if (total && to > total + 0.2) throw store.httpError(400, `原片只有 ${total.toFixed(1)} 秒，${to} 秒超出范围`);

  const dir = store.shotDir(project.id, shot.id);
  const tmpDir = path.join(dir, `_replace_${segment.id}`);
  await fsp.mkdir(tmpDir, { recursive: true });
  const parts = [];
  try {
    if (from > 0.05) {
      const head = path.join(tmpDir, "1_head.mp4");
      await runFfmpeg(["-y", "-t", String(from), "-i", baseAbs, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ar", "48000", head]);
      parts.push(head);
    }
    const mid = path.join(tmpDir, "2_mid.mp4");
    await runFfmpeg(["-y", "-i", segAbs, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ar", "48000", mid]);
    parts.push(mid);
    if (!total || to < total - 0.05) {
      const tailFile = path.join(tmpDir, "3_tail.mp4");
      await runFfmpeg(["-y", "-ss", String(to), "-i", baseAbs, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ar", "48000", tailFile]);
      const tailSize = fs.statSync(tailFile).size;
      if (tailSize > 2000) parts.push(tailFile);
    }
    const listFile = path.join(tmpDir, "list.txt");
    await fsp.writeFile(listFile, parts.map((file) => `file '${file.replace(/'/g, "'\\''")}'`).join("\n"), "utf8");
    const out = path.join(dir, `replaced-${Date.now().toString(36)}.mp4`);
    await runFfmpeg(["-y", "-f", "concat", "-safe", "0", "-i", listFile, "-c", "copy", out]);

    const probed = await probeSize(out).catch(() => ({ width: 0, height: 0 }));
    const duration = await probeDuration(out).catch(() => 0);
    const record = {
      jobId: `replaced-${Date.now().toString(36)}`,
      rel: path.relative(store.projectDir(project.id), out).split(path.sep).join("/"),
      file: path.basename(out),
      workflowKey: "segment-replace",
      at: new Date().toISOString(),
      bytes: fs.statSync(out).size,
      length: Math.round(duration * (project.fps || 24)),
      width: probed.width || 0,
      height: probed.height || 0
    };
    shot.preview = record;
    shot.previews = [record, ...(Array.isArray(shot.previews) ? shot.previews : [])].slice(0, 12);
    shot.updatedAt = new Date().toISOString();
    await store.saveProject(project);
    res.json({
      ok: true,
      shot,
      preview: record,
      url: store.toMediaUrl(project.id, out),
      replaced: { from, to, base: base.rel, seconds: Math.round((to - from) * 10) / 10 }
    });
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}));

/** 剪辑台缩略图：截某一版某一秒的一帧，按内容缓存 */
app.post("/api/projects/:id/shots/:sid/thumb", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const found = store.findShot(project, req.params.sid);
  if (!found) throw store.httpError(404, "镜头不存在");
  const shot = found.shot;
  const src = String(req.body?.src || "");
  if (!editSources(shot, project).has(src)) throw store.httpError(400, "不认识的源片段");
  const at = Math.max(0, Number(req.body?.at) || 0);
  const srcAbs = store.mediaAbsPath(project.id, src);
  if (!fs.existsSync(srcAbs)) throw store.httpError(404, "源文件不在了");

  const key = crypto.createHash("sha1").update(`${src}@${at.toFixed(2)}`).digest("hex").slice(0, 16);
  const thumbDir = path.join(store.projectDir(project.id), "thumbs");
  await fsp.mkdir(thumbDir, { recursive: true });
  const abs = path.join(thumbDir, `${key}.jpg`);
  if (!fs.existsSync(abs)) {
    await extractFrame(srcAbs, abs, at).catch(async () => {
      await extractFrame(srcAbs, abs, 0);
    });
  }
  if (!fs.existsSync(abs)) throw store.httpError(500, "截不到这一帧");
  res.json({ ok: true, url: store.toMediaUrl(project.id, abs), at });
}));

/** 剪辑台：保存片段列表（裁切区间 + 顺序） */
app.put("/api/projects/:id/shots/:sid/edit", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const found = store.findShot(project, req.params.sid);
  if (!found) throw store.httpError(404, "镜头不存在");
  const shot = found.shot;
  const clips = Array.isArray(req.body?.clips) ? req.body.clips.slice(0, 24) : [];
  const allowed = editSources(shot, project);
  const clean = [];
  for (const clip of clips) {
    const src = String(clip?.src || "");
    if (!allowed.has(src)) throw store.httpError(400, `不认识的源片段：${src}`);
    const from = Math.max(0, Number(clip?.from) || 0);
    const to = Math.max(from + 0.2, Number(clip?.to) || from + 1);
    clean.push({ src, from: Math.round(from * 100) / 100, to: Math.round(to * 100) / 100 });
  }
  shot.edit = {
    clips: clean,
    fade: Math.min(1, Math.max(0, Number(req.body?.fade) || 0)),
    result: shot.edit?.result || null,
    at: shot.edit?.at || null
  };
  shot.updatedAt = new Date().toISOString();
  const saved = await store.saveProject(project);
  res.json({ ok: true, shot: store.findShot(saved, shot.id)?.shot || shot });
}));

/** 剪辑台：渲染成一条新片子，进版本列表 */
app.post("/api/projects/:id/shots/:sid/edit/render", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const found = store.findShot(project, req.params.sid);
  if (!found) throw store.httpError(404, "镜头不存在");
  const shot = found.shot;
  const edit = shot.edit || { clips: [], fade: 0 };
  if (!edit.clips?.length) throw store.httpError(400, "剪辑台是空的，先点视频下面的「加进剪辑台」");

  const dir = store.shotDir(project.id, shot.id);
  const tmpDir = path.join(dir, `_edit_${Date.now().toString(36)}`);
  const outAbs = path.join(dir, `edited-${Date.now().toString(36)}.mp4`);
  let info;
  try {
    info = await renderEdit({
      clips: edit.clips,
      fade: Number(req.body?.fade ?? edit.fade ?? 0),
      resolve: (rel) => store.mediaAbsPath(project.id, rel),
      dir: tmpDir,
      outAbs
    });
  } catch (error) {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    throw store.httpError(500, `渲染失败：${error.message || error}`);
  }

  const record = {
    jobId: `edited-${Date.now().toString(36)}`,
    rel: path.relative(store.projectDir(project.id), outAbs).split(path.sep).join("/"),
    file: path.basename(outAbs),
    workflowKey: "edit-render",
    at: new Date().toISOString(),
    bytes: fs.statSync(outAbs).size,
    length: Math.round(info.seconds * (project.fps || 24)),
    width: info.width,
    height: info.height
  };
  shot.edit = { ...edit, fade: info.fade, result: record, at: record.at };
  shot.preview = record;
  shot.previews = [record, ...(Array.isArray(shot.previews) ? shot.previews : [])].slice(0, 12);
  shot.updatedAt = new Date().toISOString();
  await store.saveProject(project);
  res.json({ ok: true, shot, preview: record, url: store.toMediaUrl(project.id, outAbs), info });
}));

/** 这个镜头可以当剪辑源的所有相对路径 */
function editSources(shot, project) {
  const set = new Set();
  const push = (item) => {
    if (item?.rel) set.add(item.rel);
  };
  push(shot.preview);
  push(shot.final);
  push(shot.upscale);
  for (const item of shot.previews || []) push(item);
  for (const segment of shot.segments || []) push(segment.media);
  return set;
}

/** 按顺序把各段拼成整镜 */
app.post("/api/projects/:id/shots/:sid/segments/concat", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const found = store.findShot(project, req.params.sid);
  if (!found) throw store.httpError(404, "镜头不存在");
  const segments = segmentsOf(found.shot);
  const files = segments
    .map((item) => (item.media?.rel ? store.mediaAbsPath(project.id, item.media.rel) : ""))
    .filter((file) => file && fs.existsSync(file));
  if (!files.length) throw store.httpError(400, "还没有抽过任何一段");
  const missing = segments.filter((item) => !item.media?.rel).length;
  if (missing) throw store.httpError(400, `还有 ${missing} 段没抽，抽齐了再拼`);

  const dir = store.shotDir(project.id, found.shot.id);
  await fsp.mkdir(dir, { recursive: true });
  const listFile = path.join(dir, "segments.txt");
  await fsp.writeFile(listFile, files.map((file) => `file '${file.replace(/'/g, "'\\''")}'`).join("\n"), "utf8");
  const out = path.join(dir, `assembled-${Date.now().toString(36)}.mp4`);
  try {
    await runFfmpeg(["-y", "-f", "concat", "-safe", "0", "-i", listFile, "-c", "copy", out]);
  } catch {
    await runFfmpeg(["-y", "-f", "concat", "-safe", "0", "-i", listFile, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", out]);
  }
  const rel = path.relative(store.projectDir(project.id), out).split(path.sep).join("/");
  const probed = await probeSize(out).catch(() => ({ width: 0, height: 0 }));
  const total = segments.reduce((sum, item) => sum + (Number(item.seconds) || 0), 0);
  const record = {
    jobId: `assembled-${Date.now().toString(36)}`,
    rel,
    file: path.basename(out),
    workflowKey: "segments-concat",
    at: new Date().toISOString(),
    bytes: fs.statSync(out).size,
    length: Math.round(total * (project.fps || 24)),
    width: probed.width || 0,
    height: probed.height || 0
  };
  found.shot.preview = record;
  found.shot.previews = [record, ...(Array.isArray(found.shot.previews) ? found.shot.previews : [])].slice(0, 12);
  found.shot.updatedAt = new Date().toISOString();
  await store.saveProject(project);
  res.json({ ok: true, shot: found.shot, preview: record, url: store.toMediaUrl(project.id, out), segments: files.length });
}));

/* ---------------- 超分 / 修复（RelayVSR） ---------------- */

/** 把一个镜头送进超分排队：源片选成品优先，其次预览。现在是 tela 原生超分 */
async function queueUpscale(project, chapter, shot, body = {}) {
  const wantFinal = body.source === "final" || (!shot.preview?.rel && shot.final?.rel);
  const src = wantFinal ? shot.final?.rel : shot.preview?.rel;
  const srcAbs = src ? store.mediaAbsPath(project.id, src) : "";
  if (!srcAbs || !fs.existsSync(srcAbs)) return null;
  const workflowKey = body.workflowKey || project.workflows?.upscale || "relayvsr-upscale";
  return jobs.enqueue({
    project,
    chapter,
    shot,
    kind: "upscale",
    engine: "tela",
    workflowKey,
    label: `${shot.title} · 超分`,
    params: {
      srcRel: src,
      scale: Number(body.scale) || 2,
      detail: body.detail === undefined ? 1.0 : Number(body.detail),
      upscaler: body.upscaler || "relayvsr"
    }
  });
}

app.post("/api/projects/:id/shots/:sid/upscale", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const found = store.findShot(project, req.params.sid);
  if (!found) throw store.httpError(404, "镜头不存在");
  const shot = found.shot;
  if (!shot.preview?.rel && !shot.final?.rel) throw store.httpError(400, "这个镜头还没有视频，先生成预览或成品");
  const job = await queueUpscale(project, found.chapter, shot, req.body || {});
  if (!job) throw store.httpError(404, "视频文件不在了");
  res.json({ ok: true, job, source: shot.preview?.rel && req.body?.source !== "final" ? "preview" : "final" });
}));

/** 章级批量超分：一章的片子都跑完、看过没问题之后手动按一下 */
app.post("/api/projects/:id/chapters/:cid/upscale", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const chapter = project.chapters.find((c) => c.id === req.params.cid);
  if (!chapter) throw store.httpError(404, "章不存在");
  const onlyMissing = req.body?.onlyMissing !== false;
  const queued = [];
  let noVideo = 0;
  for (const shot of chapter.shots) {
    if (onlyMissing && shot.upscale?.rel) continue;
    if (!shot.preview?.rel && !shot.final?.rel) {
      noVideo += 1;
      continue;
    }
    const job = await queueUpscale(project, chapter, shot, req.body || {});
    if (job) queued.push(job);
    else noVideo += 1;
  }
  res.json({ ok: true, jobs: queued, skipped: chapter.shots.length - queued.length, noVideo });
}));

/* ---------------- 换脸（tela FaceFix：遮罩重绘脸部 + 羽化贴回） ---------------- */

/** 源片优先级：成品 → 超分 → 预览（换脸吃最高清晰度的那一版） */
async function queueFaceSwap(project, chapter, shot, body = {}) {
  const src = shot.final?.rel || shot.upscale?.rel || shot.preview?.rel;
  const srcAbs = src ? store.mediaAbsPath(project.id, src) : "";
  if (!srcAbs || !fs.existsSync(srcAbs)) return null;
  const faceRelRaw = String(body.faceRel || "").trim();
  // 前端可能直接给 /media/<pid>/... 的 url，这里统一削成项目内相对路径
  const faceRel = faceRelRaw.replace(/^\/?media\/[^/]+\//, "");
  const faceAbs = faceRel ? store.mediaAbsPath(project.id, faceRel) : String(body.faceAbs || "");
  if (!faceAbs || !fs.existsSync(faceAbs)) return { error: "换脸用的脸模图没给或不在项目里" };
  return jobs.enqueue({
    project,
    chapter,
    shot,
    kind: "faceswap",
    engine: "tela",
    workflowKey: body.workflowKey || "tela-faceswap",
    label: `${shot.title} · 换脸`,
    params: {
      srcRel: src,
      faceRel: faceRel || "",
      faceAbs: faceRel ? "" : faceAbs,
      denoise: body.denoise === undefined ? 0.95 : Number(body.denoise),
      grow: body.grow === undefined ? 6 : Number(body.grow),
      feather: body.feather === undefined ? 14 : Number(body.feather)
    }
  });
}

app.post("/api/projects/:id/shots/:sid/faceswap", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const found = store.findShot(project, req.params.sid);
  if (!found) throw store.httpError(404, "镜头不存在");
  const shot = found.shot;
  if (!shot.final?.rel && !shot.upscale?.rel && !shot.preview?.rel) {
    throw store.httpError(400, "这个镜头还没有视频，先生成预览或成品");
  }
  const job = await queueFaceSwap(project, found.chapter, shot, req.body || {});
  if (!job) throw store.httpError(404, "视频文件不在了");
  if (job.error) throw store.httpError(400, job.error);
  res.json({ ok: true, job });
}));

/* ---------------- 预览版本 ---------------- */

// 老数据没有版本列表时（只有一个 preview.mp4），删「当前预览」
app.delete("/api/projects/:id/shots/:sid/preview", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const found = store.findShot(project, req.params.sid);
  if (!found) throw store.httpError(404, "镜头不存在");
  const rel = found.shot.preview?.rel;
  if (!rel) throw store.httpError(404, "这个镜头还没有预览");
  await fsp.rm(path.join(store.projectDir(project.id), String(rel).split("/").join(path.sep)), { force: true }).catch(() => {});
  const remain = (Array.isArray(found.shot.previews) ? found.shot.previews : []).filter((p) => p.rel !== rel);
  found.shot.previews = remain;
  found.shot.preview = remain[0] || null;
  await store.saveProject(project);
  res.json({ ok: true, shot: found.shot });
}));

app.delete("/api/projects/:id/shots/:sid/previews/:jobId", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const found = store.findShot(project, req.params.sid);
  if (!found) throw store.httpError(404, "镜头不存在");
  const target = req.params.jobId;
  const list = Array.isArray(found.shot.previews) ? found.shot.previews : [];
  // 老数据没有 versions 列表，只有一个 preview：jobId 对得上当前预览也算命中
  const legacy = !list.some((p) => p.jobId === target) && found.shot.preview?.jobId === target ? found.shot.preview : null;
  const hit = list.find((p) => p.jobId === target) || legacy;
  if (!hit) throw store.httpError(404, "这个预览版本不存在");
  const remain = list.filter((p) => p.jobId !== target);
  await fsp.rm(path.join(store.projectDir(project.id), String(hit.rel || "").split("/").join(path.sep)), { force: true }).catch(() => {});
  found.shot.previews = remain;
  // 删的是当前预览，就把最新的一版顶上
  found.shot.preview = remain[0] || null;
  await store.saveProject(project);
  res.json({ ok: true, shot: found.shot });
}));

/* ---------------- 任务 / 事件 ---------------- */

app.get(
  "/api/jobs",
  wrap(async (_req, res) => res.json({ ok: true, jobs: jobs.listJobs(), restored: jobs.takeRestored(), ...jobs.queueState() }))
);

app.delete(
  "/api/jobs/:jobId",
  wrap(async (req, res) => {
    const removed = jobs.cancelJob(req.params.jobId);
    res.json({ ok: true, job: removed, ...jobs.queueState() });
  })
);

app.get("/api/events", (req, res) => {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive"
  });
  res.write(`event: ready\ndata: ${JSON.stringify({ ok: true })}\n\n`);
  const off = jobs.onEvent((job) => res.write(`event: job\ndata: ${JSON.stringify(job)}\n\n`));
  const timer = setInterval(() => res.write(": ping\n\n"), 15000);
  req.on("close", () => {
    clearInterval(timer);
    off();
  });
});

/* ---------------- 合成 / 导出 ---------------- */

/** 整集合成时每镜取哪条片的优先顺序：成品 → 二采 → 预览 */
const CONCAT_SOURCES = ["final", "upscale", "preview"];

/** 各段规格不一致时重编码拼接：统一 24fps / 画布 / 立体声 48k，没音轨的补静音 */
async function concatNormalized(project, files, out) {
  const dims = DIMS[project.aspect] || DIMS["9:16"];
  const first = await probeSize(files[0]);
  const width = Math.max(2, Math.round((first.width || dims.width) / 2) * 2);
  const height = Math.max(2, Math.round((first.height || dims.height) / 2) * 2);

  const args = ["-y"];
  const chains = [];
  const pairs = [];
  let index = 0;
  for (let i = 0; i < files.length; i += 1) {
    const src = files[i];
    args.push("-i", src);
    const vIn = index;
    index += 1;
    let aIn = vIn;
    if (!(await probeHasAudio(src))) {
      const seconds = Math.max(0.2, (await probeDuration(src).catch(() => 0)) || 5);
      args.push("-f", "lavfi", "-t", seconds.toFixed(3), "-i", "anullsrc=channel_layout=stereo:sample_rate=48000");
      aIn = index;
      index += 1;
    }
    chains.push(
      `[${vIn}:v]fps=24,scale=${width}:${height}:force_original_aspect_ratio=decrease,` +
        `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p,setpts=PTS-STARTPTS[v${i}]`
    );
    chains.push(
      `[${aIn}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,asetpts=PTS-STARTPTS[a${i}]`
    );
    pairs.push(`[v${i}][a${i}]`);
  }
  const graph = chains.join(";") + ";" + `${pairs.join("")}concat=n=${files.length}:v=1:a=1[vout][aout]`;
  await runFfmpeg([
    ...args,
    "-filter_complex", graph,
    "-map", "[vout]", "-map", "[aout]",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "192k",
    "-movflags", "+faststart",
    out
  ]);
}

app.post("/api/projects/:id/chapters/:cid/concat", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const chapter = project.chapters.find((c) => c.id === req.params.cid);
  if (!chapter) throw store.httpError(404, "章不存在");

  // 每镜取一条：成品优先，其次二采，最后预览；文件不在了就往下退
  const files = [];
  const sources = { final: 0, upscale: 0, preview: 0 };
  for (const shot of chapter.shots) {
    for (const source of CONCAT_SOURCES) {
      const rel = shot[source]?.rel;
      if (!rel) continue;
      const abs = store.mediaAbsPath(project.id, rel);
      if (!fs.existsSync(abs)) continue;
      files.push(abs);
      sources[source] += 1;
      break;
    }
  }
  if (!files.length) throw store.httpError(400, "这一章还没有可用的片（成品 / 二采 / 预览都没有）");

  const dir = path.join(store.projectDir(project.id), "output");
  await fsp.mkdir(dir, { recursive: true });
  const out = path.join(dir, `${chapter.title || chapter.id}.mp4`);

  // 分辨率 / 音轨都对得上就走流拷贝（快且无损），对不上统一重编码
  const firstSize = await probeSize(files[0]);
  const firstAudio = await probeHasAudio(files[0]);
  let sameSpec = true;
  for (const file of files.slice(1)) {
    const size = await probeSize(file);
    if (size.width !== firstSize.width || size.height !== firstSize.height) {
      sameSpec = false;
      break;
    }
    if ((await probeHasAudio(file)) !== firstAudio) {
      sameSpec = false;
      break;
    }
  }

  if (sameSpec) {
    const listFile = path.join(dir, `${chapter.id}.txt`);
    await fsp.writeFile(listFile, files.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join("\n"), "utf8");
    try {
      await runFfmpeg(["-y", "-f", "concat", "-safe", "0", "-i", listFile, "-c", "copy", out]);
    } catch {
      await concatNormalized(project, files, out);
    }
  } else {
    await concatNormalized(project, files, out);
  }

  chapter.concat = { rel: path.relative(store.projectDir(project.id), out), at: new Date().toISOString() };
  await store.saveProject(project);
  res.json({ ok: true, url: store.toMediaUrl(project.id, out), shots: files.length, sources });
}));

/* ---- 生产台：勾选若干节点产物 → 合成一条项目级片 ---- */

const MERGE_SOURCES = ["preview", "final", "upscale"];
const MERGE_LABEL = { preview: "预览", final: "成品", upscale: "二采" };
const MERGE_LIMIT = 30;
const MERGE_MAX = 60;

/** 本地时间 → 2026-12-04-225608，文件名用 */
function fileStamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}-${p(date.getHours())}${p(
    date.getMinutes()
  )}${p(date.getSeconds())}`;
}

app.post("/api/projects/:id/concat", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  // 合并前先把「文件已经不在了」的旧记录摘掉，免得列表里挂着一条打不开的
  await store.pruneMissingMedia(project).catch(() => false);
  const raw = Array.isArray(req.body?.items) ? req.body.items : [];
  if (raw.length < 2) throw store.httpError(400, "至少勾选两条产物再合并");
  if (raw.length > MERGE_MAX) throw store.httpError(400, `一次最多合并 ${MERGE_MAX} 条，分两回吧`);

  const picked = [];
  for (const item of raw) {
    const source = String(item?.source || "");
    if (!MERGE_SOURCES.includes(source)) throw store.httpError(400, "产物只能是 预览 / 成品 / 二采");
    const found = store.findShot(project, String(item?.shotId || ""));
    if (!found) throw store.httpError(404, "镜头已经不在了，刷新一下再选");
    const ref = found.shot[source];
    const label = `「${found.shot.title || "未命名镜头"}」的${MERGE_LABEL[source]}片`;
    if (!ref?.rel) throw store.httpError(400, `${label}还没有，先取消勾选它`);
    const abs = store.mediaAbsPath(project.id, ref.rel);
    if (!fs.existsSync(abs)) throw store.httpError(404, `${label}文件不在了，刷新一下`);
    picked.push({ shot: found.shot, source, abs });
  }

  const dir = path.join(store.projectDir(project.id), "output");
  await fsp.mkdir(dir, { recursive: true });
  const out = path.join(dir, `合并_${fileStamp()}.mp4`);

  // 画布以第一条勾选的产物为准；读不到尺寸就按项目画幅兜底
  const first = await probeSize(picked[0].abs);
  const dims = DIMS[project.aspect] || DIMS["9:16"];
  const width = Math.max(2, Math.round((first.width || dims.width) / 2) * 2);
  const height = Math.max(2, Math.round((first.height || dims.height) / 2) * 2);

  // 一次 filter_complex 拼完：各段统一 24fps / 画布 / 立体声 48k，没音轨的补静音。
  // 不落中间文件、不走 concat demuxer —— 那样 AAC 的编码延迟会在每段接缝处堆出音画错位。
  const args = ["-y"];
  const chains = [];
  const pairs = [];
  let index = 0;
  for (let i = 0; i < picked.length; i += 1) {
    const src = picked[i].abs;
    args.push("-i", src);
    const vIn = index;
    index += 1;
    let aIn = vIn;
    if (!(await probeHasAudio(src))) {
      const seconds = Math.max(0.2, (await probeDuration(src).catch(() => 0)) || 5);
      args.push("-f", "lavfi", "-t", seconds.toFixed(3), "-i", "anullsrc=channel_layout=stereo:sample_rate=48000");
      aIn = index;
      index += 1;
    }
    chains.push(
      `[${vIn}:v]fps=24,scale=${width}:${height}:force_original_aspect_ratio=decrease,` +
        `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p,setpts=PTS-STARTPTS[v${i}]`
    );
    chains.push(
      `[${aIn}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,` +
        `asetpts=PTS-STARTPTS[a${i}]`
    );
    pairs.push(`[v${i}][a${i}]`);
  }
  const graph =
    chains.join(";") + ";" + `${pairs.join("")}concat=n=${picked.length}:v=1:a=1[vout][aout]`;

  try {
    await runFfmpeg([
      ...args,
      "-filter_complex", graph,
      "-map", "[vout]", "-map", "[aout]",
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "192k",
      "-movflags", "+faststart",
      out
    ]);
  } catch (error) {
    throw store.httpError(500, `合并失败：${error.message || error}`);
  }

  const record = {
    id: `mg_${Date.now().toString(36)}`,
    rel: path.relative(store.projectDir(project.id), out),
    file: path.basename(out),
    at: new Date().toISOString(),
    seconds: Math.round((await probeDuration(out).catch(() => 0)) * 10) / 10,
    width,
    height,
    shots: picked.length,
    items: picked.map((p) => ({ shotId: p.shot.id, shotTitle: p.shot.title || "", source: p.source }))
  };
  project.merges = [record, ...(Array.isArray(project.merges) ? project.merges : [])];
  // 只留最近若干条，旧合并片连文件一起清掉，别把盘堆满
  const dropped = project.merges.slice(MERGE_LIMIT);
  project.merges = project.merges.slice(0, MERGE_LIMIT);
  for (const old of dropped) {
    if (old?.rel) await fsp.rm(store.mediaAbsPath(project.id, old.rel), { force: true }).catch(() => {});
  }
  await store.saveProject(project);
  res.json({ ok: true, merge: record, url: store.toMediaUrl(project.id, out) });
}));

app.delete("/api/projects/:id/merges/:mid", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const list = Array.isArray(project.merges) ? project.merges : [];
  const at = list.findIndex((m) => m.id === req.params.mid);
  if (at < 0) throw store.httpError(404, "没有这条合并片");
  const [gone] = list.splice(at, 1);
  if (gone?.rel) await fsp.rm(store.mediaAbsPath(project.id, gone.rel), { force: true }).catch(() => {});
  project.merges = list;
  await store.saveProject(project);
  res.json({ ok: true });
}));

/* 在系统文件管理器里打开项目目录（本机单用户工具，只允许 data/ 里面的路径） */

app.post("/api/projects/:id/reveal", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const root = store.projectDir(project.id);
  const rel = String(req.body?.rel || "").replace(/\\/g, "/");
  const target = rel ? path.resolve(root, rel) : root;
  const dataRoot = path.resolve(store.DATA_DIR);
  if (target !== path.resolve(root) && !target.startsWith(root + path.sep)) {
    throw store.httpError(400, "只能打开这个项目目录里的位置");
  }
  if (!target.startsWith(dataRoot + path.sep) && target !== dataRoot) {
    throw store.httpError(400, "只能打开数据目录里的位置");
  }
  if (!fs.existsSync(target)) throw store.httpError(404, "这个目录还不存在（先生成点东西吧）");

  const opener = process.platform === "win32" ? "explorer.exe"
    : process.platform === "darwin" ? "open" : "xdg-open";
  const child = spawn(opener, [target], { detached: true, stdio: "ignore" });
  child.on("error", (error) => console.warn(`[reveal] 打开失败：${error.message}`));
  child.unref();
  res.json({ ok: true, path: target });
}));

app.get("/api/projects/:id/export", wrap(async (req, res) => {
  const project = await store.loadProject(req.params.id);
  const dir = store.projectDir(project.id);
  res.attachment(`${store.safeName(project.title)}.zip`);
  const archive = archiver("zip", { zlib: { level: 6 } });
  archive.on("error", (error) => res.destroy(error));
  archive.pipe(res);
  archive.directory(dir, false);
  await archive.finalize();
}));

/* ---------------- 媒资 ---------------- */

app.get("/media/:pid/*", wrap(async (req, res) => {
  const abs = store.mediaAbsPath(req.params.pid, decodeURIComponent(req.params[0] || ""));
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw store.httpError(404, "文件不存在");
  res.sendFile(abs, { headers: { "Cache-Control": "no-cache" } });
}));

/* ---------------- 接入任意 agent（本机 MCP + 接入说明） ---------------- */
app.get("/api/agent", wrap(async (_req, res) => res.json({ ok: true, agent: agentdoc.meta() })));

app.get("/api/agent/connect", wrap(async (req, res) => {
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.send(agentdoc.connect(String(req.query.lang || "zh")));
}));

// 外部 agent 的 MCP 进程（server/mcp.mjs）打点：未配置 / 断开 / 正常 三态就靠它
app.post("/api/agent/beat", wrap(async (req, res) => {
  res.json({ ok: true, status: await agentdoc.beat(req.body || {}) });
}));

// 面板/设置里看到的副驾列表：外部 agent 报到记录 + 两条虚拟通道（直连模型 / 豆包）
async function agentStatusForUi() {
  const status = await agentdoc.status();
  // 豆包走的是窗口驱动通道，不会像 MCP 客户端那样报到；这里补一条虚拟条目，面板才选得到它
  const clients = (Array.isArray(status.clients) ? status.clients : [])
    // 主人要求：工作台里不再出现 DSH（DeepSeek Harness），它报到多少条都过滤掉
    .filter((row) => !/dsh|deepseek\s*harness/i.test(String([row?.key, row?.name, row?.label].filter(Boolean).join(" "))));
  // 直连模型也不报到：工作台自己发 HTTP，补一条虚拟条目让面板能选、能当默认
  const llmInfo = llm.status();
  clients.unshift({
    key: "api",
    name: "直连模型",
    label: `直连模型（${llmInfo.model}）`,
    online: llmInfo.ready,
    virtual: true,
    tools: null,
    lastSeen: Date.now(),
    ageSec: 0
  });
  if (!clients.some((row) => /豆包|doubao/i.test(String(row?.name || "")))) {
    clients.unshift({
      key: "doubao",
      name: "豆包",
      label: "豆包（桌面端）",
      online: true,
      virtual: true,
      tools: null,
      lastSeen: Date.now(),
      ageSec: 0
    });
  }
  // 主人删掉的副驾不再露面（虚拟通道也照此过滤，删了就删了）
  const hidden = status.hidden || { keys: [], names: [] };
  const norm = (value) => String(value || "").trim().toLowerCase();
  const visible = clients.filter(
    (row) =>
      !hidden.keys.includes(String(row.key || "")) &&
      ![row.name, row.label].map(norm).filter(Boolean).some((name) => hidden.names.includes(name))
  );
  const online = visible.filter((row) => row.online).length;
  return {
    ...status,
    clients: visible,
    online,
    state: !visible.length ? "unconfigured" : online ? "online" : "offline"
  };
}

app.get("/api/agent/status", wrap(async (_req, res) => {
  res.json({ ok: true, status: { ...(await agentStatusForUi()), defaultAgent: agentchat.readSettings().defaultAgent } });
}));

// 设置里删掉不要的副驾 / 把删掉的放回来
app.post("/api/agent/clients/hide", wrap(async (req, res) => {
  const body = req.body || {};
  await agentdoc.hideClient({ key: body.key, name: body.name });
  res.json({ ok: true, status: { ...(await agentStatusForUi()), defaultAgent: agentchat.readSettings().defaultAgent } });
}));

app.post("/api/agent/clients/unhide", wrap(async (req, res) => {
  const body = req.body || {};
  await agentdoc.unhideClient({ key: body.key, name: body.name });
  res.json({ ok: true, status: { ...(await agentStatusForUi()), defaultAgent: agentchat.readSettings().defaultAgent } });
}));

/* ---------------- 副驾记忆 / 待确认动作 ---------------- */
// 面板每轮对话前后都能读到这条线程，豆包不再「不知道你刚才同意了啥」
app.get("/api/copilot/thread", wrap(async (req, res) => {
  res.json({ ok: true, ...agentchat.threadView(String(req.query.projectId || "")) });
}));

app.post("/api/copilot/consent", wrap(async (req, res) => {
  const body = req.body || {};
  const result = await agentchat.runConsent({
    projectId: body.projectId,
    actionId: body.actionId,
    decision: body.decision
  });
  res.json({ ok: true, ...result });
}));

app.get("/api/copilot/settings", wrap(async (_req, res) => {
  res.json({ ok: true, ...agentchat.readSettings() });
}));

app.post("/api/copilot/settings", wrap(async (req, res) => {
  res.json({ ok: true, ...agentchat.writeSettings(req.body || {}) });
}));
// 右侧 AI 副驾：把面板消息交给当前已接入的 agent 执行
app.post("/api/copilot/chat", (req, res) => {
  void agentchat.chat(req.body || {}, res);
});

// 右侧 AI 副驾：把中文分镜词交给当前副驾翻成英文，只读不写
app.post("/api/copilot/translate", wrap(async (req, res) => {
  const result = await agentchat.translate(req.body || {});
  res.json({ ok: true, ...result });
}));

/* ---------------- 自己出图（tela 引擎） ---------------- */
/** 前端垫进来的参考图：data:image/...;base64 或 { name, dataUrl }，落成本机临时文件再交给 tela */
async function stageRefs(raw) {
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const out = [];
  for (const [index, item] of list.slice(0, 4).entries()) {
    const dataUrl = String(typeof item === "string" ? item : item?.dataUrl || item?.data || "");
    const match = /^data:(image\/[\w.+-]+);base64,(.+)$/i.exec(dataUrl);
    if (!match) throw store.httpError(400, `第 ${index + 1} 张参考图不是 data URL`);
    const bytes = Buffer.from(match[2], "base64");
    if (!bytes.length) throw store.httpError(400, `第 ${index + 1} 张参考图是空的`);
    if (bytes.length > 24 * 1024 * 1024) throw store.httpError(400, `第 ${index + 1} 张参考图超过 24 MB`);
    const ext = match[1].split("/")[1].replace("jpeg", "jpg").replace(/[^\w]/g, "");
    const name = String((typeof item === "object" && item?.name) || `ref${index + 1}.${ext}`);
    out.push(await tela.stageInput(bytes, name));
  }
  return out;
}

app.post("/api/gen/image", wrap(async (req, res) => {
  const refs = await stageRefs(req.body?.refs);
  const result = await gen.image({
    prompt: req.body?.prompt,
    aspect: req.body?.aspect,
    negative: req.body?.negative,
    seed: req.body?.seed,
    steps: req.body?.steps,
    refs
  });
  res.json({ ok: true, image: result, i2i: refs.length > 0 });
}));

/* 换脸（图像视图）：源可以是图也可以是视频，脸模一张图。
   - 图：--canvas 图 + 单张遮罩 + --facefix，出 png
   - 视频：分段 FaceFix 后拼回整片，音轨沿用源片 */
app.post("/api/gen/faceswap", wrap(async (req, res) => {
  const body = req.body || {};
  const src = body.source || body.src;
  const faceRaw = body.face;
  const readOne = async (item, role) => {
    const dataUrl = String(typeof item === "string" ? item : item?.dataUrl || item?.data || "");
    const match = /^data:(image|video)\/[\w.+-]+;base64,(.+)$/i.exec(dataUrl);
    if (!match) throw store.httpError(400, `${role}必须是图片或视频的 data URL`);
    const bytes = Buffer.from(match[2], "base64");
    if (!bytes.length) throw store.httpError(400, `${role}是空的`);
    if (bytes.length > 240 * 1024 * 1024) throw store.httpError(400, `${role}超过 240 MB`);
    const mime = match[1].toLowerCase();
    const ext = mime === "video" ? "mp4" : /jpe?g$/i.test(dataUrl.slice(0, 40)) ? "jpg" : "png";
    const name = String((typeof item === "object" && item?.name) || `${role}.${ext}`);
    return { abs: await tela.stageInput(bytes, name), mime, ext, name };
  };
  const source = await readOne(src, "源素材");
  const face = await readOne(faceRaw, "脸模图");
  if (face.mime !== "image") throw store.httpError(400, "脸模必须是一张图片");
  const denoise = Number(body.denoise);
  const grow = Number(body.grow);
  const feather = Number(body.feather);

  await fsp.mkdir(gen.OUT_DIR, { recursive: true });
  const started = Date.now();
  tela.setExclusive(true);
  try {
    // 一张卡只跑一个引擎：serve daemon 先放掉显存，并等它真的退出（预热加载中起 CLI 会静默退出）
    await tela.killDaemon();
    const idle = await tela.waitGpuIdle(11000, 180000);
    if (!idle) throw store.httpError(503, "显卡还没空出来（后台引擎在加载权重），等一会儿再点换脸");
    if (source.mime === "image") {
      const id = store.newId("fsimg");
      const file = `${id}.png`;
      const abs = path.join(gen.OUT_DIR, file);
      const result = await tela.faceSwapImage(source.abs, face.abs, abs, { denoise, grow, feather });
      const size = await probeSize(abs).catch(() => ({ width: 0, height: 0 }));
      res.json({
        ok: true,
        kind: "image",
        file,
        url: `/api/gen/file/${encodeURIComponent(file)}`,
        width: size.width,
        height: size.height,
        bytes: result.bytes,
        seconds: Math.round((Date.now() - started) / 100) / 10
      });
      return;
    }
    const id = store.newId("fsvid");
    const file = `${id}.mp4`;
    const abs = path.join(gen.OUT_DIR, file);
    const result = await tela.faceSwap(source.abs, face.abs, abs, { denoise, grow, feather });
    const size = await probeSize(abs).catch(() => ({ width: 0, height: 0 }));
    const duration = await probeDuration(abs).catch(() => 0);
    res.json({
      ok: true,
      kind: "video",
      file,
      url: `/api/gen/file/${encodeURIComponent(file)}`,
      width: size.width,
      height: size.height,
      duration: Math.round(duration * 10) / 10,
      bytes: result.bytes,
      seconds: Math.round((Date.now() - started) / 100) / 10
    });
  } finally {
    tela.setExclusive(false);
    await fsp.rm(source.abs, { force: true }).catch(() => {});
    await fsp.rm(face.abs, { force: true }).catch(() => {});
    // 跑完 daemon 是冷的，后台热起来，下一次出图不用再等读权重
    void tela.ensureServe().catch(() => {});
  }
}));

/* 图生视频：图像视图里拿一张图当首帧，直接出一条 3–15 秒的片子（同步等渲染，几分钟内出片） */
app.post("/api/gen/video", wrap(async (req, res) => {
  const body = req.body || {};
  const refs = await stageRefs(body.refs);
  if (!refs.length) throw store.httpError(400, "图生视频至少要垫一张图当首帧");
  const result = await gen.video({
    prompt: body.prompt,
    aspect: body.aspect,
    seconds: body.seconds,
    seed: Number.isFinite(Number(body.seed)) ? Number(body.seed) : undefined,
    steps: Number(body.steps) || undefined,
    sampler: body.sampler,
    cfg: body.cfg,
    audio: body.audio,
    refs
  });
  res.json({ ok: true, video: result });
}));

app.get("/api/gen/file/:file", wrap(async (req, res) => {
  const abs = gen.resolve(req.params.file);
  if (!fs.existsSync(abs)) throw store.httpError(404, "图片不在了");
  res.sendFile(abs);
}));

/* 从照片出一张视图：前端按 photo→face→front→side/back 的顺序一张张调这里 */
app.post("/api/photoviews/view", upload.fields([
  { name: "photo", maxCount: 1 },
  { name: "face", maxCount: 1 },
  { name: "front", maxCount: 1 }
]), wrap(async (req, res) => {
  const received = req.files || {};
  const files = {};
  for (const role of ["photo", "face", "front"]) {
    const item = received[role]?.[0];
    if (item) files[role] = { buffer: item.buffer, name: fixUploadName(item.originalname) };
  }
  const image = await photoviews.run({
    view: String(req.body?.view || ""),
    files,
    seed: Number(req.body?.seed) || undefined,
    steps: Number(req.body?.steps) || undefined
  });
  res.json({
    ok: true,
    image: { view: image.view, file: image.file, url: image.url, width: image.width, height: image.height, seconds: image.seconds, prompt: image.prompt }
  });
}));

/* 出图引擎状态：只回答「本机 tela 通不通」 */
app.get("/api/gen/status", wrap(async (_req, res) => {
  res.json({ ok: true, tela: await tela.status() });
}));

/* 配音：本机 CosyVoice3-0.5B（借用 VoiceStudio 已装的代码与权重，默认 CPU，不抢 tela 的显存） */
app.get("/api/cosy/status", wrap(async (_req, res) => {
  res.json({ ok: true, voice: await cosy.status() });
}));

app.post("/api/cosy/warm", wrap(async (_req, res) => {
  res.json({ ok: true, voice: await cosy.warm() });
}));

app.post("/api/cosy/speak", wrap(async (req, res) => {
  const body = req.body || {};
  const voice = body.voice && typeof body.voice === "object" ? body.voice : {};
  let refAudio = String(body.refAudio || "").trim();
  if (refAudio && !path.isAbsolute(refAudio)) throw store.httpError(400, "refAudio 必须是本地绝对路径");
  // 不传参考音就按 voice 的性别/年龄/音高造底声，避免一律落回权重自带的女声示例音
  let refSource = refAudio ? "reference" : "";
  if (!refAudio) {
    const base = await cosy.ensureBaseRef(voice);
    refAudio = base.path;
    refSource = base.fallback ? "default-clip" : "base";
  }
  const preset = cosy.candidates(voice, 1)[0];
  const instruct = String(body.instruct || "").trim() || (Object.keys(voice).length ? preset.instruct : "");
  const result = await cosy.speak({
    text: body.text,
    refAudio,
    refText: body.refText,
    instruct,
    speed: Number(body.speed) || preset.speed,
    seed: Number.isFinite(Number(body.seed)) ? Number(body.seed) : undefined
  });
  res.json({ ok: true, voice: result, clone: refSource === "reference", refSource });
}));

/* VoiceStudio 服务：直接借它正在跑的 TTS（默认 127.0.0.1:3900），音色用它的音色档案 */
app.get("/api/voicestudio/status", wrap(async (_req, res) => {
  res.json({ ok: true, voicestudio: await voicestudio.status() });
}));

app.get("/api/voicestudio/voices", wrap(async (_req, res) => {
  try {
    res.json({ ok: true, voices: await voicestudio.voices() });
  } catch (error) {
    res.json({ ok: false, voices: [], error: String(error?.message || error) });
  }
}));

/* 工作台自己的出图 / 出片历史：直接读 data/out 目录，按修改时间倒序，最多 120 条 */
app.get("/api/gen/library", wrap(async (_req, res) => {
  const names = await fsp.readdir(gen.OUT_DIR).catch(() => []);
  const items = [];
  for (const name of names) {
    if (!/\.(png|jpe?g|webp|mp4|webm)$/i.test(name)) continue;
    const abs = path.join(gen.OUT_DIR, name);
    const stat = await fsp.stat(abs).catch(() => null);
    if (!stat) continue;
    items.push({
      file: name,
      url: `/api/gen/file/${encodeURIComponent(name)}`,
      kind: /\.(mp4|webm)$/i.test(name) ? "video" : "image",
      bytes: stat.size,
      mtime: stat.mtime.toISOString()
    });
  }
  items.sort((a, b) => String(b.mtime).localeCompare(String(a.mtime)));
  res.json({ ok: true, items: items.slice(0, 120) });
}));

/* 在系统文件管理器里打开 data/out（出图/出片目录）；带 file 就在里面选中那个文件 */
app.post("/api/gen/reveal", wrap(async (req, res) => {
  const outDir = path.resolve(gen.OUT_DIR);
  await fsp.mkdir(outDir, { recursive: true }).catch(() => {});
  const name = String(req.body?.file || "").replace(/[\\/]+/g, "");
  let target = outDir;
  if (name) {
    target = path.resolve(outDir, name);
    if (path.dirname(target) !== outDir) throw store.httpError(400, "文件名不对");
    if (!fs.existsSync(target)) throw store.httpError(404, "这个文件不在了（可能被清理了）");
  }
  const opener = process.platform === "win32" ? "explorer.exe"
    : process.platform === "darwin" ? "open" : "xdg-open";
  // Windows 的 explorer 用 /select, 才能真正把文件选亮，直接给目录就只是打开
  const args = process.platform === "win32" && name ? [`/select,${target}`] : [target];
  const child = spawn(opener, args, { detached: true, stdio: "ignore" });
  child.on("error", (error) => console.warn(`[reveal] 打开失败：${error.message}`));
  child.unref();
  res.json({ ok: true, path: target });
}));

/* ---------------- 自己的剪辑时间线（data/edits + 本机 ffmpeg） ---------------- */
const edUpload = multer({ dest: path.join(os.tmpdir(), "h3desk-media"), limits: { fileSize: 2 * 1024 * 1024 * 1024 } });

app.get("/api/edits", wrap(async (_req, res) => res.json({ ok: true, items: await edits.list() })));

app.post("/api/edits", wrap(async (req, res) => {
  const doc = await edits.create({ name: req.body?.name, width: req.body?.width, height: req.body?.height });
  res.json({ ok: true, edit: doc });
}));

app.get("/api/edits/:id", wrap(async (req, res) => res.json({ ok: true, ...(await edits.get(req.params.id)) })));

app.post("/api/edits/:id/operations", wrap(async (req, res) => {
  const result = await edits.operate(req.params.id, {
    revision: req.body?.revision,
    operations: req.body?.operations
  });
  res.json({ ok: true, ...result });
}));

app.post("/api/edits/:id/export", wrap(async (req, res) => {
  const video = await edits.exportMp4(req.params.id);
  res.json({ ok: true, video });
}));

app.post("/api/edits/media", edUpload.single("file"), wrap(async (req, res) => {
  if (!req.file) throw store.httpError(400, "没有收到文件");
  const saved = await edits.saveMedia(req.file.path, req.file.originalname || "");
  res.json({ ok: true, media: saved });
}));

app.get("/api/media/:file", wrap(async (req, res) => {
  res.sendFile(edits.resolveMedia(req.params.file));
}));

/* ---------------- 互动影游 ---------------- */
// 独立的互动影游作品库（data/interactive/<gid>），跟短剧项目解耦；素材导入时复制进作品自己的 media
games.mount(app, wrap);
// 兼容：早期挂在短剧项目下的互动工程
interactive.mount(app, wrap);

app.use("/api", (req, res) => {
  console.warn(`[404] ${req.method} ${req.originalUrl}`);
  res.status(404).json({ ok: false, error: `接口不存在：${req.method} ${req.path}` });
});

function explicitJson(limitMb) {
  return express.json({ limit: `${limitMb}mb` });
}

/* ---------------- 3D 子应用 + 前端 ---------------- */

const PUBLIC_3D = path.join(store.ROOT, "public", "3d");
app.use("/3d", express.static(PUBLIC_3D, { index: "index.html" }));

if (PROD) {
  const dist = path.join(store.ROOT, "dist");
  if (!fs.existsSync(path.join(dist, "index.html"))) {
    console.error("[启动] 没找到 dist/index.html，先跑 npm run build");
    process.exit(1);
  }
  app.use(express.static(dist, { index: false }));
  app.get("*", (_req, res) => res.sendFile(path.join(dist, "index.html")));
} else {
  const { createServer } = await import("vite");
  const vite = await createServer({
    root: store.ROOT,
    // Express 不接管 WebSocket 升级，HMR 通道起不来；显式关掉，免得控制台一直报
    // 「WebSocket connection failed」。改完前端刷新页面即可，服务端改动重启进程。
    server: { middlewareMode: true, hmr: false },
    appType: "spa"
  });
  app.use(vite.middlewares);
}

app.use((error, _req, res, _next) => {
  const status = error?.status || 500;
  if (status >= 500) console.error("[server]", error);
  res.status(status).json({ ok: false, error: String(error?.message || error) });
});

app.listen(PORT, HOST, () => {
  console.log(`\n  H3 导演工作台  →  http://${HOST}:${PORT}`);
  // 桌面版每次启动换随机端口；把真实地址写到数据目录，MCP 进程靠它找回工作台
  try {
    const reach = HOST === "0.0.0.0" || HOST === "::" ? "127.0.0.1" : HOST;
    fs.writeFileSync(path.join(store.DATA_DIR, "workbench-url.txt"), `http://${reach}:${PORT}`, "utf8");
  } catch (error) {
    console.error("[启动] 写 workbench-url.txt 失败", error);
  }
  console.log(`  模式：${PROD ? "生产构建" : "开发（Vite middleware）"}`);
  console.log(`  出片引擎：tela（${tela.resolveConfig().base}）`);
  console.log(`  数据目录：${store.DATA_DIR}\n`);
  // tela daemon 后台预热：用户写提示词的这几十秒里，19.4 GB 权重的冷启动就跑完了
  if (!process.argv.includes("--no-engine") && process.env.DIRECTOR_NO_ENGINE !== "1") tela.warm();
  reportPrecheck();
});

/** 启动自检：把缺的模型/节点/工具打到控制台，界面也会读同一份结果 */
function reportPrecheck() {
  precheck
    .getCheck({ refresh: true })
    .then((result) => {
      console.log(`  环境自检：${result.summary}`);
      for (const item of result.checks) {
        if (item.level === "ok") continue;
        const mark = item.level === "error" ? "✗" : "!";
        console.log(`   ${mark} ${item.label}：${String(item.detail).slice(0, 300)}`);
        if (item.fix) {
          for (const line of String(item.fix).split("\n")) console.log(`       ${line}`);
        }
      }
      if (!result.ok) console.log("  → 界面右上角「环境」能看到完整清单与下载位置\n");
      else console.log("\n");
    })
    .catch((error) => console.error("  环境自检出错：", error));
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    process.exit(0);
  });
}
