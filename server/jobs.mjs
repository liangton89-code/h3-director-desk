// 任务队列：一个 GPU 一次只跑一条，预览 / 生产 / 造型室共用，进度通过 SSE 推给前端。
import fs from "node:fs";
import path from "node:path";
import fsp from "node:fs/promises";
import * as comfy from "./comfy.mjs";
import * as tela from "./tela.mjs";
import * as engine from "./engine.mjs";
import { applyParams, keepRefSlots, loadWorkflow, refImageNodes, seedInputs } from "./workflows.mjs";
import { buildShotWorkflow } from "./sequence.mjs";
import { assetPath, DATA_DIR, findShot, loadProject, mediaAbsPath, newId, projectDir, saveProject, shotDir, toMediaUrl } from "./store.mjs";
import { extractTail, probeSize } from "./ffmpeg.mjs";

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
    engine: job.engine || "comfy",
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
    engine: job.engine || "comfy",
    queuedAt: job.queuedAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    elapsed: job.startedAt
      ? Math.round(((job.finishedAt ? Date.parse(job.finishedAt) : Date.now()) - Date.parse(job.startedAt)) / 1000)
      : 0,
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

/** 取消还没开跑的排队任务（运行中的请去 ComfyUI 里中断） */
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
    // ComfyUI 这一侧没有单任务取消：队列是单并发的，中断就是中断「正在跑的这条」
    job.cancelRequested = true;
    job.status = "canceled";
    job.error = "已取消（已请求中断 ComfyUI 当前任务）";
    job.finishedAt = new Date().toISOString();
    job.firstFrame = null;
    job.refImages = [];
    persist();
    broadcast(job);
    void comfy.interrupt().catch(() => {});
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
  if (queue.length >= 8) {
    throw Object.assign(new Error("队列已满（8 条待跑），等一会再排"), { status: 429 });
  }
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
    // 出片引擎：comfy（默认，走 ComfyUI 图工作流）/ tela（H3 视频的第二条链路）
    engine: input.engine === "tela" ? "tela" : "comfy",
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

function isSequenceWorkflow(api) {
  return Object.values(api || {}).some((node) => node?.class_type === "AICG3D_H3SequenceSegment");
}

function isUpscaleWorkflow(api) {
  return Object.values(api || {}).some((node) => node?.class_type === "RelayVSRConditioning");
}

/** 超分/修复工作流：只要把源视频、细节保留度、输出前缀三处填上。 */
function buildUpscalePrompt(api, params) {
  const out = JSON.parse(JSON.stringify(api));
  for (const node of Object.values(out)) {
    if (node.class_type === "LoadVideo") node.inputs.file = String(params.videoFile || "");
    if (node.class_type === "VSRDecode" && params.detail !== undefined) node.inputs.detail = Number(params.detail);
    if (node.class_type === "SaveVideo" && params.prefix) node.inputs.filename_prefix = String(params.prefix);
  }
  return { api: out };
}

/**
 * voice_state 里的 reference 必须是 ComfyUI input 目录里的文件。
 * 正常上传流程会写成 h3desk_voice_* 并且已经传进 input；但脚本生成的工程可能直接写裸文件名，
 * 此时 ComfyUI 只会报「Prompt outputs failed validation」，看不出是哪段音频没了。
 * 这里在提交前先把每个参考音落到 input：本地有源文件就重传（覆盖），找不到就明确报错不生产。
 */
async function prepareVoiceRefs(job, params) {
  const state = params.voiceState;
  if (!state?.roles?.length) return;
  const project = await loadProject(job.projectId);
  const assets = (project.assets || []).filter((a) => a.type === "character");
  for (const role of state.roles) {
    const ref = String(role.reference || "").trim();
    if (!ref) continue;
    const asset =
      assets.find((a) => a.name === role.name) ||
      assets.find((a) => a.name && role.name && (a.name.includes(role.name) || role.name.includes(a.name))) ||
      assets.find((a) => a.voice?.referenceFile === ref);

    // 源文件位置：优先按资产里登记的那段样音，其次按 reference 本身的文件名猜
    const sound = (asset?.sounds || []).find((s) => s.id === asset?.voice?.referenceSoundId && s.file);
    const candidates = [];
    if (asset && sound?.file) candidates.push(assetPath(project.id, asset.id, sound.file));
    if (asset) candidates.push(assetPath(project.id, asset.id, ref));
    const abs = candidates.find((item) => item && fs.existsSync(item));

    if (!abs) {
      if (await comfy.hasInputFile(ref)) continue; // input 里已经有这份音频，直接用
      throw new Error(
        `角色「${role.name || role.id}」的参考音 ${ref} 在本机找不到，这条不生产。` +
          `请到造型室重新上传参考音，或取消参考音只用文字描述。`
      );
    }
    const buffer = await fsp.readFile(abs);
    const ext = (abs.match(/\.[a-z0-9]+$/i) || [".wav"])[0].toLowerCase();
    role.reference = await comfy.uploadImage(
      buffer,
      `h3desk_voice_${project.id}_${asset?.id || role.id}_${role.seat}${ext}`,
      "参考音"
    );
  }
}

/** 序列型工作流（界面版序列节点插件）：整段参数由 buildShotWorkflow 重新拼，不走 applyParams。 */
async function buildSequencePrompt(job, api, params) {
  await prepareVoiceRefs(job, params);
  const images = [];
  for (const item of job.refImages || []) {
    if (!item?.buffer) continue;
    const uploaded = await comfy.uploadImage(item.buffer, item.name || "ref.png", "参考图");
    images.push({ filename: uploaded });
  }
  job.refUsed = images.length;
  let guideImage = "";
  if (job.guideFrame?.buffer) {
    guideImage = await comfy.uploadImage(job.guideFrame.buffer, job.guideFrame.name || "guide.png", "首帧参考");
    job.guideUsed = guideImage;
  }
  const built = buildShotWorkflow(api, {
    prompt: String(params.prompt || ""),
    seconds: Number(params.seconds) || 5,
    aspect: params.aspect,
    resolution: params.resolution,
    steps: params.steps,
    seed: Number.isInteger(params.seed) ? params.seed : job.seed,
    // 即使一张参考图都没有也要写：模板自带的 media_state 指向模板作者那边的图，
    // 本机没有这些文件，ComfyUI 会直接校验失败（Media Loader cannot find input file）
    mediaState: { images, audios: [], videos: [] },
    voiceState: params.voiceState,
    guideImage,
    prefix: params.prefix
  });
  for (const warning of built.warnings || []) console.warn(`[${job.id}] ${warning}`);
  return { api: built.api };
}

async function run(job) {
  job.status = "running";
  job.startedAt = new Date().toISOString();
  broadcast(job);

  if (job.engine === "tela") return runTela(job);

  const { api, map } = await loadWorkflow(job.workflowKey);
  const params = { ...job.params };

  if (job.firstFrame?.buffer) {
    params.image = await comfy.uploadImage(job.firstFrame.buffer, job.firstFrame.name || "first-frame.png");
  }

  // 参考图（ref2va）：按槽位顺序上传，逐槽塞进对应的 LoadImage 节点；用不到的槽删掉
  if (job.refImages?.length) {
    const slots = refImageNodes(api);
    keepRefSlots(api, Math.min(job.refImages.length, slots.length));
    const extra = { ...(params.extra || {}) };
    for (let i = 0; i < job.refImages.length && i < slots.length; i++) {
      const item = job.refImages[i];
      if (!item?.buffer) continue;
      const uploaded = await comfy.uploadImage(item.buffer, item.name || `ref-${i}.png`, "参考图");
      extra[slots[i]] = { ...(extra[slots[i]] || {}), image: uploaded };
    }
    params.extra = extra;
    job.refSlots = slots.length;
    job.refUsed = Math.min(job.refImages.length, slots.length);
  }

  // 种子：调用方指定了（比如造型室按角色固定）就用指定的，否则每次随机换一张脸
  const seeds = seedInputs(api);
  if (seeds.length) {
    const fixed = Number.isInteger(params.seed) ? params.seed : job.seed;
    const base = Number.isInteger(fixed) && fixed >= 0 ? fixed : Math.floor(Math.random() * 2 ** 31);
    const extra = { ...(params.extra || {}) };
    seeds.forEach((hit, index) => {
      extra[hit.node] = { ...(extra[hit.node] || {}), [hit.field]: base + index };
    });
    params.extra = extra;
    job.seedUsed = base;
  }

  const built = isSequenceWorkflow(api)
    ? await buildSequencePrompt(job, api, params)
    : isUpscaleWorkflow(api)
      ? buildUpscalePrompt(api, params)
      : applyParams(api, map, params);
  const promptApi = built.api;
  const promptId = await comfy.submitPrompt(promptApi);
  job.promptId = promptId;
  broadcast(job);

  const started = Date.now();
  let entry = null;
  // 掉队检测：引擎重启过 / 队列被清掉时，这条 prompt 在 ComfyUI 那边已经不存在了，
  // 老代码会一直等到 30 分钟超时，界面就卡在「运行中」。连续怀疑 40 次（约 60 秒）就判死。
  let missing = 0;
  while (Date.now() - started < 30 * 60 * 1000) {
    await sleep(1500);
    const hist = await comfy.history(promptId).catch(() => null);
    const record = hist?.[promptId];
    if (!record) {
      const ids = await comfy.queueIds().catch(() => null);
      if (ids && !ids.has(promptId)) {
        if (++missing >= 40) {
          throw new Error(
            "这条任务在 ComfyUI 那边已经不见了（引擎大概重启过，或者队列被清空），请重新提交。"
          );
        }
      } else if (ids) {
        missing = 0;
      }
      continue;
    }
    missing = 0;
    if (record.status?.status_str === "error") {
      const messages = (record.status?.messages || []).map((m) => JSON.stringify(m)).join(" ");
      throw new Error(`ComfyUI 执行报错：${messages.slice(0, 500)}`);
    }
    if (record.outputs && Object.keys(record.outputs).length) {
      entry = record;
      break;
    }
  }
  if (!entry) throw new Error("等待超时（30 分钟没出结果）");

  const project = await loadProject(job.projectId);

  // 试音 → 存成该资产下的声音素材（mp3/flac 由 SaveAudio 决定扩展名）
  if (job.kind === "sound" && job.assetId) {
    const asset = (project.assets || []).find((a) => a.id === job.assetId);
    if (!asset) throw new Error("资产已被删除，结果丢弃");
    const soundId = newId("snd");
    let absPath = "";
    const info = await comfy.downloadOutput(
      entry.outputs,
      (picked) => {
        const ext = (String(picked.filename).match(/\.[a-z0-9]+$/i) || [".mp3"])[0].toLowerCase();
        absPath = assetPath(project.id, asset.id, `${soundId}${ext}`);
        return absPath;
      },
      { prefer: "audio" }
    );
    asset.sounds = asset.sounds || [];
    asset.sounds.push({
      id: soundId,
      label: job.soundLabel || "试音",
      text: job.soundText || "",
      source: "comfy",
      file: path.basename(absPath),
      url: toMediaUrl(project.id, absPath),
      voice: job.voiceUsed || {},
      seed: job.soundSeed || 0,
      workflowKey: job.workflowKey,
      bytes: info.bytes,
      createdAt: new Date().toISOString()
    });
    await saveProject(project);
    job.url = toMediaUrl(project.id, absPath);
    job.file = info.file;
    broadcast(job);
    return;
  }

  // 造型室出图 → 存成该资产下的新变体
  if (job.assetId) {
    const asset = (project.assets || []).find((a) => a.id === job.assetId);
    if (!asset) throw new Error("资产已被删除，结果丢弃");
    const probeDir = shotDir(project.id, `_probe_${job.id}`);
    const probe = path.join(probeDir, "probe.bin");
    const info = await comfy.downloadOutput(entry.outputs, probe);
    const raw = await fsp.readFile(probe);
    await fsp.rm(probeDir, { recursive: true, force: true }).catch(() => {});
    const ext = (info.file.match(/\.[a-z0-9]+$/i) || [".png"])[0].toLowerCase();
    const variantId = newId("var");
    const abs = assetPath(project.id, asset.id, `${variantId}${ext}`);
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    await fsp.writeFile(abs, raw);
    asset.variants.push({
      id: variantId,
      label: job.params?.variantLabel || "造型室出图",
      note: "",
      source: "comfy",
      workflowKey: job.workflowKey,
      prompt: job.params?.prompt || "",
      file: `${variantId}${ext}`,
      url: toMediaUrl(project.id, abs),
      createdAt: new Date().toISOString()
    });
    if (!asset.cover) asset.cover = variantId;
    await saveProject(project);
    job.url = toMediaUrl(project.id, abs);
    job.file = info.file;
    broadcast(job);
    return;
  }

  const dir = shotDir(project.id, job.shotId);
  await fsp.mkdir(dir, { recursive: true });
  // 预览每次另存一份，旧的不覆盖，方便前后版本对比；分段抽卡按段号存
  const fileName =
    job.kind === "preview"
      ? `preview-${job.id}.mp4`
      : job.kind === "segment"
        ? `seg-${job.segmentId}.mp4`
        : `${job.kind}.mp4`;
  const abs = path.join(dir, fileName);
  const info = await comfy.downloadOutput(entry.outputs, abs);
  await recordShotVideo(job, project, abs, info);
}

/**
 * 镜头级出片后的统一记账：写 preview / final / segment 记录、维护 12 个预览版本、抽尾帧。
 * ComfyUI 与 tela 两条链路共用，避免两边各写一份导致行为漂移。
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
      engine: job.engine || "comfy",
      at: new Date().toISOString(),
      bytes: info.bytes,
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
    if (found.shot.exportTail && job.kind !== "upscale" && job.kind !== "segment") {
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

/** 声音册里这个角色绑的参考音在本机的位置（referenceFile 是 ComfyUI input 名，得翻回资产里的音频文件） */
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
function audioRefsFromPrompt(project, promptText) {
  const text = String(promptText || "");
  const pictureNo = new Map();
  for (const hit of text.matchAll(/(?:<Picture\s*(\d+)>|图\s*(\d+))\s*=\s*([^\s；;，,、。<]+)/g)) {
    pictureNo.set(Number(hit[1] || hit[2]), hit[3]);
  }
  const subjectPicture = new Map();
  for (const hit of text.matchAll(/<Subject\s*(\d+)[^\n]*?<Picture\s*(\d+)>/g)) {
    subjectPicture.set(Number(hit[1]), Number(hit[2]));
  }
  const audioSubject = new Map();
  for (const hit of text.matchAll(/<Audio\s*(\d+)[^\n]*?<Subject\s*(\d+)>/g)) {
    if (!audioSubject.has(Number(hit[1]))) audioSubject.set(Number(hit[1]), Number(hit[2]));
  }

  const characters = (project.assets || []).filter((a) => a.type === "character");
  const assetByName = (file) => {
    const name = String(file).replace(/\.[^.]+$/, "");
    return (
      characters.find((a) => a.name === name) ||
      characters.find((a) => name.includes(a.name) || a.name.includes(name)) ||
      null
    );
  };
  const out = [];
  for (const audioNo of [...audioSubject.keys()].sort((a, b) => a - b)) {
    const picNo = subjectPicture.get(audioSubject.get(audioNo));
    const asset = picNo ? assetByName(pictureNo.get(picNo) || "") : null;
    const abs = asset ? voiceAudioAbs(project, { name: asset.name }) : "";
    if (abs) out.push(abs);
  }
  return out;
}

/**
 * tela 出片：tela 没有队列，/render 阻塞到出片为止，所以这里不做轮询，只做
 * 「落 refs → 起 daemon → 一次同步渲染 → 写盘 → 老记账」。
 * 只服务镜头级视频（预览 / 生产），造型室出图、超分、试音仍走 ComfyUI。
 */
async function runTela(job) {
  const params = { ...job.params };
  const project = await loadProject(job.projectId);

  // tela 只有 H3 视频这一条链。项目里选的是超分 / 出图 / 试音时不能静默出一段视频
  const wf = await loadWorkflow(job.workflowKey).catch(() => null);
  if (wf && !Object.values(wf.api || {}).some((node) => /H3|MiniMax/i.test(String(node?.class_type || "")))) {
    throw new Error(`「${job.workflowKey}」不是 H3 视频工作流，tela 出不了这个；要出这一镜请把引擎切回 ComfyUI`);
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
  if (!refs.length) throw new Error("tela 出片至少要一张参考图（Ref2VA 没有参考图会退化成空镜）");

  // 声音册：角色绑了参考音的，把那段音频也交进去（tela 按扩展名认音频 ref），尽量锁住音色。
  // 注意：tela 的 /render 只收一个音频 ref（源码 serve.cpp 里 `out.audio = ref.path`，后一个覆盖前一个），
  // 传两条不会双音色，只会变成最后一条——所以只给第一条，并在镜头上说明。
  const audioRefs = audioRefsFromPrompt(project, params.prompt);
  if (audioRefs.length > 1) {
    job.tailError = `tela 一次只能带一个音色参考（这条取了第一个），其余角色按文字描述生成；要双音色请把这条切回 ComfyUI`;
  }
  if (audioRefs.length) refs.push(audioRefs[0]);

  const seconds = Number(params.seconds) || (Number(params.length) || 124) / 24;
  // 画幅跟项目走。不能写 size:"0.92mp"，那是「跟随第一张参考图比例」，角色卡是方图时整条片子就成正方形了。
  // 出片分辨率保持 1312x736（16:9，0.97 MP），这是用户定的规格；别再降档。
  const shotSize = tela.sizeFor(params.aspect || project.aspect || "16:9");
  const body = {
    prompt: String(params.prompt || ""),
    out: abs,
    refs,
    width: shotSize.width,
    height: shotSize.height,
    frames: tela.framesFor(seconds),
    audio: String(params.audio || "generate"),
    sampler: String(params.sampler || "lcm"),
    // 配了 pika 4-step LoRA 就是 4 步；没 LoRA 的 euler 要 25 步左右才收得住
    steps: Number(params.steps) || (String(params.sampler || "lcm") === "lcm" ? 4 : 25),
    cfg: Number.isFinite(Number(params.cfg)) ? Number(params.cfg) : 1.0,
    seed: Number.isInteger(params.seed) && params.seed >= 0 ? params.seed : -1
  };
  job.label = job.label || "预览";
  broadcast(job);

  // 把请求体留一份，出问题（慢、报错）时能直接对照 .tela 里的独立测试
  await fsp.writeFile(path.join(DATA_DIR, "tela", "last-request.json"), JSON.stringify(body, null, 2), "utf8").catch(
    () => {}
  );

  // 显存互斥：tela 自己已经常驻就不用查；没常驻时先确认 ComfyUI 没在出片，并让它把模型吐出来
  const before = await tela.status();
  if (!(before.ok && before.ready)) {
    const comfyState = await comfy.status();
    if (comfyState.ok && comfyState.queueRunning > 0) {
      throw new Error("ComfyUI 还有活儿在跑，等它出来或点顶栏「中断」再切 tela（一张卡一次只能跑一个引擎）");
    }
    // ComfyUI 常驻会把卡占住，tela 只能用低驻留模式（实测慢 3 倍以上）。
    // 所以不论它报多少空闲显存，起 tela 前一律让它把模型吐出来。
    if (comfyState.ok) {
      await comfy.free();
      await sleep(3000);
      // /free 有时只卸模型不归还进程占的显存；tela 模式下直接把 ComfyUI 停掉，一张卡只跑一个引擎。
      if (engine.getMode() === "tela") {
        const left = await freeVramGb();
        if (left !== null && left < 6) await engine.stopAny();
      }
    }
  }

  if (job.cancelRequested) throw new Error("已取消");
  await tela.ensureServe();
  if (job.cancelRequested) throw new Error("已取消");
  const result = await tela.render(body);
  const bytes = (await fsp.stat(abs)).size;
  job.renderMs = result.wall_ms || Math.round(result.wallSec * 1000);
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

    await tela.killDaemon();
    await engine.ensure();
    const videoFile = await comfy.uploadImage(
      await fsp.readFile(srcAbs),
      `h3desk_up_${project.id.slice(-6)}_${found.shot.id.slice(-6)}_${newId("up")}.mp4`,
      "视频"
    );
    return enqueue({
      project,
      chapter: found.chapter,
      shot: found.shot,
      kind: "upscale",
      workflowKey: project.workflows?.upscale || "relayvsr-upscale",
      label: `${found.shot.title} · 超分`,
      params: {
        videoFile,
        detail: 1.0,
        prefix: `h3desk/${project.id}/${found.shot.id}/upscale`
      }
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
      { timeout: 4000 },
      (error, stdout) => {
        if (error) return resolve(null);
        const mb = Number(String(stdout).trim().split(/\r?\n/)[0]);
        resolve(Number.isFinite(mb) ? mb / 1024 : null);
      }
    );
  });
}
