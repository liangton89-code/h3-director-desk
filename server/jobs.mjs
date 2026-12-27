// 任务队列：一个 GPU 一次只跑一条，预览 / 生产 / 造型室共用，进度通过 SSE 推给前端。
import fs from "node:fs";
import path from "node:path";
import fsp from "node:fs/promises";
import * as tela from "./tela.mjs";
import { loadWorkflow } from "./workflows.mjs";
import { assetPath, DATA_DIR, findShot, loadProject, mediaAbsPath, newId, projectDir, saveProject, shotDir, toMediaUrl } from "./store.mjs";
import { extractTail, probeSize } from "./ffmpeg.mjs";
import { audioRefEntries, audioRefNames, rewriteAudioTags } from "./audioRefs.mjs";

const jobs = new Map();
const queue = [];
const listeners = new Set();
let activeId = null;

export function onEvent(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/* ---------------- 队列落盘：服务重启后接着跑 ---------------- */
// 队列原本只活在内存里，进程一重启就全丢（跑了一半的镜头没人接手）。
// 这里把「在跑 / 排队」的任务连同要用的参考图写到 data/jobs.json + data/jobs-spool/，
// 下次启动读回来重新排队；已经出完的片子还在项目目录里，不受影响。

const QUEUE_FILE = path.join(DATA_DIR, "jobs.json");
const SPOOL_DIR = path.join(DATA_DIR, "jobs-spool");
const KEEP_HISTORY = 12;
let restoredCount = 0;
let persistTimer = null;

/** 前端读一次就清零：只提示「上次重启有几条被接回来了」 */
export function takeRestored() {
  const count = restoredCount;
  restoredCount = 0;
  return count;
}

function serializableJob(job) {
  return {
    id: job.id,
    kind: job.kind,
    status: job.status,
    projectId: job.projectId,
    projectTitle: job.projectTitle,
    chapterId: job.chapterId || "",
    chapterTitle: job.chapterTitle || "",
    shotId: job.shotId || "",
    shotLabel: job.shotLabel || "",
    segmentId: job.segmentId || "",
    assetId: job.assetId || "",
    label: job.label || "",
    workflowKey: job.workflowKey,
    engine: job.engine || "tela",
    params: job.params || null,
    seed: job.seed === undefined ? null : job.seed,
    soundLabel: job.soundLabel || "",
    soundText: job.soundText || "",
    soundSeed: job.soundSeed || 0,
    voiceUsed: job.voiceUsed || null,
    queuedAt: job.queuedAt,
    startedAt: job.startedAt || "",
    finishedAt: job.finishedAt || "",
    url: job.url || "",
    file: job.file || "",
    error: job.error || "",
    tailError: job.tailError || "",
    promptId: job.promptId || "",
    renderMs: job.renderMs || 0,
    renderStartedAt: job.renderStartedAt || 0,
    spool: job.spool || null
  };
}

/** 攒一下再写，避免一条任务里连续几次状态变化都去落盘 */
function persist() {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    void writeQueue();
  }, 200);
}

async function writeQueue() {
  const live = [...jobs.values()].filter((job) => job.status === "queued" || job.status === "running");
  const history = [...jobs.values()]
    .filter((job) => job.status === "done" || job.status === "error")
    .sort((a, b) => String(b.finishedAt || b.queuedAt).localeCompare(String(a.finishedAt || a.queuedAt)))
    .slice(0, KEEP_HISTORY);
  const ids = new Set([...live, ...history].map((job) => job.id));
  const data = {
    savedAt: new Date().toISOString(),
    queue: queue.filter((id) => ids.has(id)),
    activeId: activeId && ids.has(activeId) ? activeId : null,
    jobs: [...live, ...history].map(serializableJob)
  };
  const tmp = `${QUEUE_FILE}.tmp`;
  try {
    await fsp.writeFile(tmp, JSON.stringify(data, null, 2), "utf8");
    await fsp.rename(tmp, QUEUE_FILE);
  } catch (error) {
    console.log(`  [jobs] 队列落盘失败：${String(error?.message || error)}`);
  }
}

/** 把这几张参考图挪到磁盘上（Buffer 没法直接进 JSON），重启时再读回来 */
async function spoolJob(job) {
  const entries = [];
  if (job.firstFrame?.buffer) entries.push(["firstFrame", job.firstFrame, "first"]);
  if (job.guideFrame?.buffer) entries.push(["guideFrame", job.guideFrame, "guide"]);
  for (let i = 0; i < (job.refImages || []).length; i++) {
    const item = job.refImages[i];
    if (item?.buffer) entries.push([`ref${i}`, item, `ref-${i}`]);
  }
  if (!entries.length) return;
  const spool = { refImages: [] };
  try {
    for (const [key, item, prefix] of entries) {
      const safe = String(item.name || "ref.png").replace(/[^\w.\-]+/g, "_").slice(-48) || "ref.png";
      const rel = path.posix.join(job.id, `${prefix}-${safe}`);
      await fsp.mkdir(path.join(SPOOL_DIR, job.id), { recursive: true });
      await fsp.writeFile(path.join(SPOOL_DIR, rel), item.buffer);
      const entry = { file: rel, name: item.name || safe };
      if (key === "firstFrame") spool.firstFrame = entry;
      else if (key === "guideFrame") spool.guideFrame = entry;
      else spool.refImages.push(entry);
    }
    if (!spool.refImages.length) delete spool.refImages;
    job.spool = spool;
  } catch (error) {
    // 落盘失败不影响这次出片，只是重启后这条接不回来
    job.spool = null;
    console.log(`  [jobs] 参考图落盘失败：${String(error?.message || error)}`);
  }
}

function dropSpool(id) {
  void fsp.rm(path.join(SPOOL_DIR, id), { recursive: true, force: true }).catch(() => {});
}

/** 把 spool 里的图读回 Buffer；缺文件返回 false，这条就别自动续跑了 */
async function hydrateBuffers(job) {
  const spool = job.spool;
  job.firstFrame = null;
  job.guideFrame = null;
  job.refImages = [];
  if (!spool) return false;
  const read = async (entry) => {
    if (!entry?.file) return null;
    const buffer = await fsp.readFile(path.join(SPOOL_DIR, entry.file)).catch(() => null);
    return buffer ? { buffer, name: entry.name || path.basename(entry.file) } : null;
  };
  if (spool.firstFrame) {
    const item = await read(spool.firstFrame);
    if (!item) return false;
    job.firstFrame = item;
  }
  if (spool.guideFrame) {
    const item = await read(spool.guideFrame);
    if (!item) return false;
    job.guideFrame = item;
  }
  for (const entry of spool.refImages || []) {
    const item = await read(entry);
    if (!item) return false;
    job.refImages.push(item);
  }
  return true;
}

async function restoreQueue() {
  let data = null;
  try {
    // 有人手改过这个文件的话可能带 BOM，去掉再解析
    const raw = await fsp.readFile(QUEUE_FILE, "utf8");
    data = JSON.parse(raw.replace(/^\uFEFF/, ""));
  } catch {
    return;
  }
  const items = Array.isArray(data?.jobs) ? data.jobs : [];
  if (!items.length) return;
  // 按落盘时的排队顺序接回来
  const order = Array.isArray(data.queue) ? data.queue : [];
  const rank = (job) => {
    const index = order.indexOf(job.id);
    return index < 0 ? order.length : index;
  };
  items.sort((a, b) => rank(a) - rank(b));
  for (const item of items) {
    const job = { ...item, cancelRequested: false };
    const interrupted = job.status === "running" || job.status === "queued";
    if (interrupted) {
      job.status = "queued";
      job.startedAt = "";
      job.finishedAt = "";
      job.renderStartedAt = 0;
      job.renderMs = 0;
      job.error = "";
      job.promptId = "";
      if (!(await hydrateBuffers(job))) {
        job.status = "error";
        job.error = "上次中断时缓存的参考图已经不在了，这条没法自动续跑，请重新排";
      } else {
        restoredCount += 1;
      }
    }
    jobs.set(job.id, job);
    if (job.status === "queued") queue.push(job.id);
  }
  if (restoredCount) console.log(`  [jobs] 已接回 ${restoredCount} 条上次没跑完的任务，继续排队`);
  persist();
  if (queue.length) void pump();
}

void restoreQueue();

function broadcast(job) {
  const payload = snapshot(job);
  for (const fn of listeners) {
    try {
      fn(payload);
    } catch {
      /* 忽略单个订阅者异常 */
    }
  }
}

export function snapshot(job) {
  return {
    id: job.id,
    kind: job.kind,
    status: job.status,
    projectId: job.projectId,
    projectTitle: job.projectTitle,
    shotId: job.shotId,
    shotLabel: job.shotLabel,
    assetId: job.assetId || "",
    chapterTitle: job.chapterTitle,
    workflowKey: job.workflowKey,
    engine: job.engine || "tela",
    queuedAt: job.queuedAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    elapsed: job.startedAt
      ? Math.round(((job.finishedAt ? Date.parse(job.finishedAt) : Date.now()) - Date.parse(job.startedAt)) / 1000)
      : 0,
    /** 纯生成耗时（毫秒）：从 tela 真正开始算片起算，不含冷启 daemon、落参考图这些启动开销 */
    renderMs: job.renderMs || 0,
    renderStartedAt: job.renderStartedAt || 0,
    url: job.url || "",
    file: job.file || "",
    error: job.error || "",
    promptId: job.promptId || "",
    label: job.label || ""
  };
}

export function listJobs() {
  return [...jobs.values()]
    .sort((a, b) => String(b.queuedAt).localeCompare(String(a.queuedAt)))
    .slice(0, 80)
    .map(snapshot);
}

export function queueState() {
  return {
    activeId,
    running: activeId ? snapshot(jobs.get(activeId)) : null,
    pending: queue.map((id) => snapshot(jobs.get(id))).filter(Boolean),
    history: listJobs().filter((j) => j.status === "done" || j.status === "error").slice(0, 12)
  };
}

/** 取消还没开跑的排队任务（运行中的直接把 tela 的渲染进程抑掉） */
export function cancelJob(id) {
  const job = jobs.get(String(id || ""));
  if (!job) throw Object.assign(new Error("任务不存在"), { status: 404 });
  if (job.status === "running") {
    // tela 的 /render 是同步调用，没有取消接口，只能把 daemon 掐了（下一次出片自动重启）
    if (job.engine === "tela") {
      job.cancelRequested = true;
      job.status = "canceled";
      job.error = "已取消（渲染进程已终止）";
      job.finishedAt = new Date().toISOString();
      job.firstFrame = null;
      job.refImages = [];
      persist();
      broadcast(job);
      void tela.cancelRender();
      void tela.killDaemon().catch(() => {});
      return snapshot(job);
    }
    job.cancelRequested = true;
    job.status = "canceled";
    job.error = "已取消";
    job.finishedAt = new Date().toISOString();
    job.firstFrame = null;
    job.refImages = [];
    persist();
    broadcast(job);
    return snapshot(job);
  }
  if (job.status !== "queued") {
    throw Object.assign(new Error(`这条已经${job.status === "done" ? "完成" : "结束"}了，不用取消`), { status: 409 });
  }
  const index = queue.indexOf(job.id);
  if (index >= 0) queue.splice(index, 1);
  job.status = "canceled";
  job.finishedAt = new Date().toISOString();
  job.firstFrame = null;
  job.error = "已取消";
  dropSpool(job.id);
  persist();
  broadcast(job);
  return snapshot(job);
}

export async function enqueue(input) {
  // 不设队列上限：整片一次全排（几百条也只是排队，真正开跑永远只有一条）
  const job = {
    id: newId("job"),
    kind: input.kind,
    status: "queued",
    projectId: input.project.id,
    projectTitle: input.project.title,
    chapterId: input.chapter?.id || "",
    chapterTitle: input.chapter?.title || "",
    shotId: input.shot?.id || "",
    shotLabel: input.shot?.title || "",
    segmentId: input.segmentId || "",
    assetId: input.asset?.id || "",
    label: input.label || input.shot?.title || input.asset?.name || input.kind,
    workflowKey: input.workflowKey,
    // 全工作台只有一个引擎：tela
    engine: pickEngine(input.workflowKey, input.engine),
    params: input.params,
    firstFrame: input.firstFrameBuffer ? { buffer: input.firstFrameBuffer, name: input.firstFrameName } : null,
    // 序列型工作流（buildSequencePrompt）只认 guideFrame；入队方一律传 firstFrameBuffer，
    // 所以这里必须回落，否则首帧/上一镜尾帧永远进不了生成。
    guideFrame: input.guideFrame?.buffer
      ? { buffer: input.guideFrame.buffer, name: input.guideFrame.name }
      : input.firstFrameBuffer
        ? { buffer: input.firstFrameBuffer, name: input.firstFrameName }
        : null,
    refImages: Array.isArray(input.refImages) ? input.refImages.map((item) => ({ buffer: item.buffer, name: item.name })) : [],
    seed: input.seed === undefined || input.seed === null ? null : Number(input.seed),
    soundLabel: input.soundLabel || "",
    soundText: input.soundText || "",
    soundSeed: Number(input.soundSeed) || 0,
    voiceUsed: input.voiceUsed || null,
    queuedAt: new Date().toISOString()
  };
  jobs.set(job.id, job);
  queue.push(job.id);
  broadcast(job);
  await spoolJob(job);
  persist();
  void pump();
  return snapshot(job);
}

async function pump() {
  if (activeId || !queue.length) return;
  activeId = queue.shift();
  const job = jobs.get(activeId);
  try {
    await run(job);
    if (job.cancelRequested) job.status = "canceled";
    else job.status = "done";
  } catch (error) {
    job.status = job.cancelRequested ? "canceled" : "error";
    job.error = job.cancelRequested ? "已取消" : String(error?.message || error);
  } finally {
    job.finishedAt = new Date().toISOString();
    job.firstFrame = null;
    job.refImages = [];
    dropSpool(job.id);
    persist();
    broadcast(job);
    activeId = null;
    setTimeout(() => void pump(), 250);
  }
}

/** tela 能接的工作流（H3 视频的预览 / 生产链、本地 CLI 跑的 RelayVSR 超分，以及 FaceFix 换脸） */
export const TELA_WORKFLOWS = new Set(["h3-sequence-api", "h3-ref2va-hyperflow", "relayvsr-upscale", "tela-faceswap"]);

/** 工作台只有 tela 一个引擎，定下任务走哪条链；非 H3 工作流直接拒。 */
export function pickEngine(workflowKey, requested) {
  if (requested && requested !== "tela") {
    throw Object.assign(new Error(`工作台只跑 tela，不支持「${requested}」引擎`), { status: 400 });
  }
  if (!TELA_WORKFLOWS.has(String(workflowKey || ""))) {
    throw Object.assign(
      new Error(`「${workflowKey || "未指定"}」不是 tela 能跑的 H3 视频工作流`),
      { status: 400 }
    );
  }
  return "tela";
}

async function run(job) {
  job.status = "running";
  job.startedAt = new Date().toISOString();
  broadcast(job);

  if (job.engine === "tela" && job.kind === "upscale") return runTelaUpscale(job);
  if (job.engine === "tela" && job.kind === "faceswap") return runTelaFaceSwap(job);
  if (job.engine === "tela") return runTela(job);

  // 工作台只跑 tela，非 tela 的任务一律拒掉
  throw new Error(`这条任务（${job.workflowKey} / ${job.engine}）工作台接不了：出片链路只剩 tela`);
}

/**
 * 镜头级出片后的统一记账：写 preview / final / segment 记录、维护 12 个预览版本、抽尾帧。
 */
async function recordShotVideo(job, project, abs, info) {
  const dir = path.dirname(abs);
  const found = findShot(project, job.shotId);
  if (found) {
    const rel = path.relative(projectDir(project.id), abs).split(path.sep).join("/");
    // 序列工作流与超分工作流不经过 width/height 参数，真实尺寸直接探测片子
    const probed = await probeSize(abs).catch(() => ({ width: 0, height: 0 }));
    const record = {
      jobId: job.id,
      rel,
      file: info.file,
      workflowKey: job.workflowKey,
      engine: job.engine || "tela",
      at: new Date().toISOString(),
      bytes: info.bytes,
      /** 生成耗时（毫秒，不含启动）——预览卡片上直接显示这个数 */
      renderMs: Number(job.renderMs) || 0,
      /** 冷启动耗时（毫秒）：起 daemon / 读权重那段，单独记，不揉进生成时长 */
      startupMs: Number(job.startupMs) || 0,
      /** 这次出片是不是吃了热 daemon（true=没花启动时间） */
      hotServed: job.hotServed !== false,
      length: Number(info.length) || Number(job.params?.length) || 0,
      // 探测到的真实尺寸优先于请求参数：参数可能是项目默认值，跟片子的真实宽高不是一回事
      width: probed.width || Number(job.params?.width) || 0,
      height: probed.height || Number(job.params?.height) || 0
    };
    if (job.kind === "segment") {
      const seg = (found.shot.segments || []).find((item) => item.id === job.segmentId);
      if (seg) {
        seg.media = record;
        seg.at = record.at;
      }
    } else {
      found.shot[job.kind] = record;
    }
    found.shot.updatedAt = new Date().toISOString();

    if (job.kind === "preview") {
      const all = [record, ...(Array.isArray(found.shot.previews) ? found.shot.previews : [])];
      // 最多留 12 个版本，多出来的连文件一起删
      for (const old of all.slice(12)) {
        const oldAbs = path.join(projectDir(project.id), String(old.rel || "").split("/").join(path.sep));
        await fsp.rm(oldAbs, { force: true }).catch(() => {});
      }
      found.shot.previews = all.slice(0, 12);
    }

    // 勾了「抽尾帧给下一镜」的，出完自动抽一张尾帧（失败不影响任务本身）
    if (found.shot.exportTail && job.kind !== "upscale" && job.kind !== "segment" && job.kind !== "faceswap") {
      const tailAbs = path.join(dir, "tail.jpg");
      try {
        await extractTail(abs, tailAbs);
        found.shot.tail = {
          rel: path.relative(projectDir(project.id), tailAbs).split(path.sep).join("/"),
          source: job.kind === "final" ? "final" : "preview",
          atAt: new Date().toISOString()
        };
      } catch (error) {
        job.tailError = String(error?.message || error);
      }
    }

    await saveProject(project);
    job.url = toMediaUrl(project.id, abs);
  }
  job.file = info.file;
  broadcast(job);
}

/** 声音册里这个角色绑的参考音在本机的位置（referenceFile 存在资产里，得翻回音频文件路径） */
function voiceAudioAbs(project, role) {
  const assets = (project.assets || []).filter((a) => a.type === "character");
  const ref = String(role.reference || "").trim();
  const asset =
    assets.find((a) => a.name === role.name) ||
    assets.find((a) => a.name && role.name && (a.name.includes(role.name) || role.name.includes(a.name))) ||
    assets.find((a) => a.voice?.referenceFile === ref);
  if (!asset) return "";
  const sounds = (asset.sounds || []).filter((s) => s.file);
  // 声音册里的参考音：显式指定优先，其次拿 referenceFile 去掉 h3desk_voice_<资产>_ 前缀后比文件名
  const stem = ref.replace(/^h3desk_voice_[^_]+_/, "").replace(/\.[^.]+$/, "");
  const sound =
    sounds.find((s) => s.id === asset.voice?.referenceSoundId) ||
    (stem
      ? sounds.find((s) => {
          const base = path.basename(String(s.file), path.extname(String(s.file)));
          return base === stem || stem.endsWith(base) || base.endsWith(stem);
        })
      : null) ||
    (ref ? sounds.find((s) => ref.endsWith(String(s.file)) || path.basename(ref) === String(s.file)) : null);
  const candidates = [];
  if (sound?.file) candidates.push(assetPath(project.id, asset.id, sound.file));
  if (ref) candidates.push(assetPath(project.id, asset.id, path.basename(ref)));
  return candidates.find((item) => item && fs.existsSync(item)) || "";
}

/**
 * 从提示词里算出「<Audio N>」对应哪张参考图/哪个角色，再把该角色的参考音排进去。
 * 提示词是固定格式：<Audio 1> is the voice reference of <Subject 3> → <Subject 3> … in <Picture 3>
 * → <Picture 3>=C01_主持人.png。voiceState 在英文提示词下会把 <Audio N> 后面的 "reference" 当角色名
 * （voice.mjs 的解析只认中文写法），所以这里不复用它，直接按这三步对。
 */
export function audioRefsFromPrompt(project, promptText) {
  const out = [];
  for (const name of audioRefNames(project, promptText)) {
    const abs = voiceAudioAbs(project, { name });
    if (abs) out.push(abs);
  }
  return out;
}

/**
 * 往前找最近一条已出片的预览（最多回看 40 镜），抽它的尾帧当这一镜的首帧。
 * 只给 tela 用。
 */
async function chainFrameFromPrev(project, job) {
  const shots = (project.chapters || []).flatMap((chapter) => chapter.shots || []);
  const index = shots.findIndex((shot) => shot.id === job.shotId);
  if (index <= 0) return null;
  const dir = shotDir(project.id, job.shotId);
  await fsp.mkdir(dir, { recursive: true });
  for (let i = index - 1; i >= 0 && i >= index - 40; i -= 1) {
    const prev = shots[i];
    const rel = prev?.preview?.rel;
    if (!rel) continue;
    const abs = mediaAbsPath(project.id, rel);
    if (!fs.existsSync(abs)) continue;
    const out = path.join(dir, `chain-${prev.id}.jpg`);
    try {
      await extractTail(abs, out);
    } catch {
      continue;
    }
    if (!fs.existsSync(out)) continue;
    return { buffer: await fsp.readFile(out), name: `chain_${prev.id}.jpg`, from: prev.title || prev.id };
  }
  return null;
}

/**
 * tela 出片：tela 没有队列，/render 阻塞到出片为止，所以这里不做轮询，只做
 * 「落 refs → 起 daemon → 一次同步渲染 → 写盘 → 老记账」。
 * 只服务镜头级视频（预览 / 生产）。
 */
async function runTela(job) {
  const params = { ...job.params };
  const project = await loadProject(job.projectId);

  // tela 只有 H3 视频这一条链。项目里选的是超分 / 出图 / 试音时不能静默出一段视频
  const wf = await loadWorkflow(job.workflowKey).catch(() => null);
  if (wf && !Object.values(wf.api || {}).some((node) => /H3|MiniMax/i.test(String(node?.class_type || "")))) {
    throw new Error(`「${job.workflowKey}」不是 H3 视频工作流，tela 出不了这个`);
  }
  const dir = shotDir(project.id, job.shotId);
  await fsp.mkdir(dir, { recursive: true });
  const fileName = job.kind === "preview" ? `preview-${job.id}.mp4` : `${job.kind}.mp4`;
  const abs = path.join(dir, fileName);

  // tela 只吃本机路径，没有上传接口：把上传的图先写成本机文件
  const refs = [];
  if (job.firstFrame?.buffer) {
    refs.push(await tela.stageInput(job.firstFrame.buffer, job.firstFrame.name || "first-frame.png", { size: "0.92mp" }));
  }
  for (const item of job.refImages || []) {
    if (item?.buffer) refs.push(await tela.stageInput(item.buffer, item.name || "ref.png", { size: "0.92mp" }));
  }
  // 没有参考图的镜（后面那些 AI 生成的分镜词没写「参考图清单」）：拿上一镜已出片的尾帧当首帧，
  // 既不空镜、又能接住前后镜的画风。只看前 3 镜，中间有断档也能跨过去。
  if (!refs.length) {
    const chained = await chainFrameFromPrev(project, job);
    if (chained) {
      refs.push(await tela.stageInput(chained.buffer, chained.name, { size: "0.92mp" }));
      job.tailError = `这一镜没有参考图，用「${chained.from}」的尾帧当首帧（tela 必须带图）`;
    }
  }
  if (!refs.length) throw new Error("tela 出片至少要一张参考图（Ref2VA 没有参考图会退化成空镜）");

  // 声音册：角色绑了参考音的，把每段音频都交进去（tela 按扩展名认音频 ref）。
  // tela 0.5.20 的 /v1/videos 支持多条音频 ref（--audio generate 多说话人），这里全部带上，
  // 对应提示词里的 <Audio N>；不会再只取第一条。
  const audioEntries = audioRefEntries(project, params.prompt);
  const audioNames = new Map(audioEntries.map((item) => [item.no, item.name]));
  const audioMap = new Map();
  const audioPaths = [];
  for (const item of audioEntries) {
    const absAudio = voiceAudioAbs(project, { name: item.name });
    if (absAudio) {
      audioPaths.push(absAudio);
      audioMap.set(item.no, audioPaths.length);
    } else {
      audioMap.set(item.no, null);
    }
  }
  const audioPrompt = audioEntries.length ? rewriteAudioTags(params.prompt, audioMap, audioNames) : String(params.prompt || "");
  if (audioPaths.length) refs.push(...audioPaths);

  const seconds = Number(params.seconds) || (Number(params.length) || 124) / 24;
  // 画幅跟项目走。不能写 size:"0.92mp"，那是「跟随第一张参考图比例」，角色卡是方图时整条片子就成正方形了。
  // 档位 auto / high / 2k → 0.97 / 1.5 / 2.07 MP；老项目的 360P…1080P 一律当 auto（历史上就是按 0.97 MP 出的）。
  const shotMp = tela.mpFor(project.resolution || params.resolution);
  const shotSize = tela.sizeFor(params.aspect || project.aspect || "16:9", shotMp);
  // 采样档位必须和真正加载的权重配对：LCM/4 步是给 4-step 蒸馏 LoRA 用的。
  // 没挂 LoRA 还跑 4 步就是欠去噪——引擎自己会报 "can produce under-denoised video and quiet audio"，
  // 表象是皮肤发蜡、边缘发软、几何每帧轻微漂（看着“抖”）。
  const engine = tela.runtimeConfig();
  const distilled = /turbo|4-?step|lightning|distill|pika|dwd|fast/i.test(String(engine.lora || "none"));
  let sampler = String(params.sampler || (distilled ? "lcm" : "euler"));
  let steps = Number(params.steps);
  if (!Number.isFinite(steps) || steps <= 0) steps = sampler === "lcm" ? 4 : 24;
  if (!distilled && sampler === "lcm" && steps <= 8) {
    sampler = "euler";
    steps = 24;
    job.tailError = `引擎没挂蒸馏 LoRA（lora=${engine.lora || "none"}），4 步 lcm 会欠去噪，已自动改成 ${steps} 步 euler`;
  }
  const body = {
    prompt: audioPrompt,
    out: abs,
    refs,
    width: shotSize.width,
    height: shotSize.height,
    frames: tela.framesFor(seconds),
    audio: String(params.audio || "generate"),
    sampler,
    // 配了 4-step / turbo 蒸馏 LoRA 才走 4 步；没 LoRA 的 euler 要 20 步以上才收得住
    steps,
    cfg: Number.isFinite(Number(params.cfg)) ? Number(params.cfg) : distilled ? 1.0 : 4.0,
    seed: Number.isInteger(params.seed) && params.seed >= 0 ? params.seed : -1
  };
  job.label = job.label || "预览";
  broadcast(job);

  // 把请求体留一份，出问题（慢、报错）时能直接对照 .tela 里的独立测试
  await fsp.writeFile(path.join(DATA_DIR, "tela", "last-request.json"), JSON.stringify(body, null, 2), "utf8").catch(
    () => {}
  );

  // 显存互斥：tela 自己已经常驻就不用查；没常驻时先看显存够不够，不够就把 tela 旧 daemon 抑掉
  const before = await tela.status();
  if (!(before.ok && before.ready)) {
    const left = await freeVramGb();
    if (left !== null && left < 4) {
      // 卡被别人占着：先把 tela 自己残留的 daemon 清干净再起，否则只能跑低驻留模式（实测慢 3 倍）
      await tela.killDaemon().catch(() => {});
      await sleep(1500);
    }
  }

  if (job.cancelRequested) throw new Error("已取消");
  const bootStarted = Date.now();
  await tela.ensureServe();
  job.startupMs = Date.now() - bootStarted;
  job.hotServed = before.ok && before.ready;
  if (job.cancelRequested) throw new Error("已取消");
  // 从这里往后才是真在算片：前面落参考图、查显存、冷起 daemon 都算启动，不计进生成时长
  job.renderStartedAt = Date.now();
  broadcast(job);
  const result = await tela.render(body);
  const bytes = (await fsp.stat(abs)).size;
  // tela 自报的 elapsed_s 是它自己算片的时间（含参考图编码/排队的极少部分），优先用它
  job.genMs = Math.round((result.genSec || result.wallSec) * 1000);
  job.renderMs = job.genMs || result.wall_ms || Math.round(result.wallSec * 1000);
  // tela 的帧数会被量化到 17k+5 的档位，实际时长以它回传的 frames 为准
  await recordShotVideo(job, project, abs, {
    file: fileName,
    bytes,
    length: result.frames ? Math.round((result.frames / 24) * 24) : 0
  });

  // 成片（不是预览/分段）自动接一道超分：只有渲染分辨率低于 0.6 MP 时才需要（960x544 → 1920x1088）。
  // 1312x736 已经是 720p 级别，再 2× 到 2624x1472 只是白花 75 s，跳过。
  const renderedMp = ((shotSize.width || 0) * (shotSize.height || 0)) / 1e6;
  if (job.kind !== "preview" && job.kind !== "segment" && renderedMp > 0 && renderedMp < 0.6) {
    await chainUpscale(job);
  }
}

/** tela 原生超分：本地 CLI（--upscaler）跑完直接落盘成 shot.upscale */
async function runTelaUpscale(job) {
  const project = await loadProject(job.projectId);
  const found = findShot(project, job.shotId);
  if (!found) throw new Error("镜头不存在");
  const srcRel = String(job.params?.srcRel || "");
  const srcAbs = srcRel ? mediaAbsPath(project.id, srcRel) : "";
  if (!srcAbs || !fs.existsSync(srcAbs)) throw new Error("源视频不在了");
  const dir = shotDir(project.id, job.shotId);
  await fsp.mkdir(dir, { recursive: true });
  const abs = path.join(dir, "upscale.mp4");
  job.label = job.label || `${found.shot.title} · 超分`;
  broadcast(job);

  // 一张卡只跑一个引擎：serve daemon 先放掉显存，再起 CLI（独占期间不要后台预热来抢/杀）
  tela.setExclusive(true);
  let result;
  try {
    await tela.killDaemon();
    await tela.waitGpuRoom(11000, 90000);
    if (job.cancelRequested) throw new Error("已取消");
    result = await tela.upscale(srcAbs, abs, {
      scale: job.params?.scale || 2,
      detail: job.params?.detail,
      upscaler: job.params?.upscaler || "relayvsr",
      onProgress: (line) => {
        job.progressLine = line;
        broadcast(job);
      }
    });
  } finally {
    tela.setExclusive(false);
  }
  job.renderMs = Math.round(result.wallSec * 1000);
  const prev = found.shot.preview || found.shot.final || {};
  await recordShotVideo(job, project, abs, {
    file: "upscale.mp4",
    bytes: result.bytes,
    length: Number(prev.length) || 0,
    width: Number(prev.width) || 0,
    height: Number(prev.height) || 0
  });
  // 超分是 CLI 独占显存，跑完 daemon 是冷的；这里顺手后台热起，下一个预览就不用再等读权重
  void tela.ensureServe().catch(() => {});
}

/**
 * tela 原生换脸（FaceFix 链路）：遮罩算好之后整段重绘脸部并羽化贴回，原片运镜/背景/音轨不动。
 * 落盘成 shot.faceswap，不覆盖 preview/final/upscale。
 */
async function runTelaFaceSwap(job) {
  const project = await loadProject(job.projectId);
  const found = findShot(project, job.shotId);
  if (!found) throw new Error("镜头不存在");
  const srcRel = String(job.params?.srcRel || "");
  const srcAbs = srcRel ? mediaAbsPath(project.id, srcRel) : "";
  if (!srcAbs || !fs.existsSync(srcAbs)) throw new Error("源视频不在了");
  const faceRel = String(job.params?.faceRel || "");
  const faceAbs = faceRel ? mediaAbsPath(project.id, faceRel) : String(job.params?.faceAbs || "");
  if (!faceAbs || !fs.existsSync(faceAbs)) throw new Error("换脸用的脸模图不在了");

  const dir = shotDir(project.id, job.shotId);
  await fsp.mkdir(dir, { recursive: true });
  const abs = path.join(dir, "faceswap.mp4");
  job.label = job.label || `${found.shot.title} · 换脸`;
  broadcast(job);

  // 一张卡只跑一个引擎：serve daemon 先放掉显存，等驱动真回收了再起 CLI（不等就会 OOM 静默退出）
  // 同时打上独占标记：否则后台的 daemon 预热降档重试会 taskkill 掉正在跑的 CLI
  tela.setExclusive(true);
  let result;
  try {
    await tela.killDaemon();
    await tela.waitGpuRoom(11000, 90000);
    if (job.cancelRequested) throw new Error("已取消");
    result = await tela.faceSwap(srcAbs, faceAbs, abs, {
      denoise: job.params?.denoise,
      grow: job.params?.grow,
      feather: job.params?.feather,
      pick: job.params?.pick,
      onProgress: (line) => {
        job.progressLine = line;
        broadcast(job);
      }
    });
  } finally {
    tela.setExclusive(false);
  }
  job.renderMs = Math.round(result.wallSec * 1000);
  const prev = found.shot.final || found.shot.upscale || found.shot.preview || {};
  await recordShotVideo(job, project, abs, {
    file: "faceswap.mp4",
    bytes: result.bytes,
    length: Number(prev.length) || 0,
    width: Number(prev.width) || 0,
    height: Number(prev.height) || 0
  });
  // 换脸也是 CLI 独占显存，跑完顺手后台热起 daemon，下一次预览不用再等读权重
  void tela.ensureServe().catch(() => {});
}

/**
 * tela 的快档成片再走一遍 RelayVSR 2×。失败不影响已经出好的成片，只在任务上留一句提示。
 */
async function chainUpscale(job) {
  if (job.cancelRequested) return null;
  try {
    const project = await loadProject(job.projectId);
    const found = findShot(project, job.shotId);
    const rel = found?.shot?.[job.kind]?.rel;
    const srcAbs = rel ? mediaAbsPath(project.id, rel) : "";
    if (!srcAbs || !fs.existsSync(srcAbs)) return null;

    return enqueue({
      project,
      chapter: found.chapter,
      shot: found.shot,
      kind: "upscale",
      engine: "tela",
      workflowKey: project.workflows?.upscale || "relayvsr-upscale",
      label: `${found.shot.title} · 超分`,
      params: { srcRel: rel, scale: 2, upscaler: "relayvsr" }
    });
  } catch (error) {
    job.tailError = `成片已出，但自动超分没起来：${error?.message || error}`;
    return null;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 驱动层剩余显存（GB）；拿不到就返回 null，不阻断出片 */
async function freeVramGb() {
  const { execFile } = await import("node:child_process");
  return new Promise((resolve) => {
    execFile(
      "nvidia-smi",
      ["--query-gpu=memory.free", "--format=csv,noheader,nounits"],
      { timeout: 4000, windowsHide: true },
      (error, stdout) => {
        if (error) return resolve(null);
        const mb = Number(String(stdout).trim().split(/\r?\n/)[0]);
        resolve(Number.isFinite(mb) ? mb / 1024 : null);
      }
    );
  });
}
