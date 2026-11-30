// 任务队列：一个 GPU 一次只跑一条，预览 / 生产 / 造型室共用，进度通过 SSE 推给前端。
import path from "node:path";
import fsp from "node:fs/promises";
import * as comfy from "./comfy.mjs";
import { applyParams, keepRefSlots, loadWorkflow, refImageNodes, seedInputs } from "./workflows.mjs";
import { buildShotWorkflow } from "./sequence.mjs";
import { assetPath, findShot, loadProject, newId, projectDir, saveProject, shotDir, toMediaUrl } from "./store.mjs";
import { extractTail, probeSize } from "./ffmpeg.mjs";

const jobs = new Map();
const queue = [];
const listeners = new Set();
let activeId = null;

export function onEvent(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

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
    throw Object.assign(new Error("这条已经在跑了，取消不了；要停工请点顶栏的「中断」或去 ComfyUI 里取消"), {
      status: 409
    });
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
    params: input.params,
    firstFrame: input.firstFrameBuffer ? { buffer: input.firstFrameBuffer, name: input.firstFrameName } : null,
    guideFrame: input.guideFrame?.buffer ? { buffer: input.guideFrame.buffer, name: input.guideFrame.name } : null,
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
  void pump();
  return snapshot(job);
}

async function pump() {
  if (activeId || !queue.length) return;
  activeId = queue.shift();
  const job = jobs.get(activeId);
  try {
    await run(job);
    job.status = "done";
  } catch (error) {
    job.status = "error";
    job.error = String(error?.message || error);
  } finally {
    job.finishedAt = new Date().toISOString();
    job.firstFrame = null;
    job.refImages = [];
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

/** 序列型工作流（界面版序列节点插件）：整段参数由 buildShotWorkflow 重新拼，不走 applyParams。 */
async function buildSequencePrompt(job, api, params) {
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
      at: new Date().toISOString(),
      bytes: info.bytes,
      length: Number(job.params?.length) || 0,
      width: Number(job.params?.width) || probed.width || 0,
      height: Number(job.params?.height) || probed.height || 0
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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
